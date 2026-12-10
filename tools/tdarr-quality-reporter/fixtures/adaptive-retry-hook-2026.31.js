// media-fidelity-quality-retry-2026.31
// Appended to the existing adaptive plugin. Every retry still runs all source,
// HDR and sample checks, then applies the platform's bounded lower-CQ plan.
// A planned encoder pass (uncapped GPU measurement or SVT-AV1 on the CPU) runs
// the same checks outside the CQ chain and is re-confirmed before encoding.
const adaptiveBeforeQualityRetry = module.exports;
module.exports = async (args) => {
  const fs = require('fs');
  const { createHash, createHmac, randomBytes } = require('crypto');
  const user = args.variables.user;
  const finish = outputNumber => ({ outputFileObj: args.inputFileObj, outputNumber, variables: args.variables });
  try {
    const sourcePath = args.originalLibraryFile && args.originalLibraryFile._id;
    if (!sourcePath || args.inputFileObj._id !== sourcePath) throw new Error('Quality retries must start from the original source');
    const stat = await fs.promises.stat(sourcePath);
    const fingerprint = createHash('sha256').update(`${sourcePath}\n${stat.size}\n${stat.mtimeMs}\n${stat.ino}`).digest('hex');
    const endpoint = new URL(fs.readFileSync('/app/configs/vmaf-tools/media-fidelity-webhook-url', 'utf8').trim());
    endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/retry-plan';
    const secret = fs.readFileSync('/app/configs/vmaf-tools/media-fidelity-webhook-secret', 'utf8').trim();
    if (!secret || endpoint.username || endpoint.password) throw new Error('Invalid quality retry endpoint configuration');
    const requestPlan = () => new Promise((resolve, reject) => {
      const transport = endpoint.protocol === 'http:' ? require('http') : endpoint.protocol === 'https:' ? require('https') : null;
      if (!transport) return reject(new Error('Unsupported retry endpoint protocol'));
      const body = JSON.stringify({ sourcePath, sourceFingerprint: fingerprint, sourceSizeBytes: stat.size, reanalysisPolicy: 'quality-search-2026.22' });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = randomBytes(16).toString('hex');
      const requestPath = endpoint.pathname + endpoint.search;
      const signature = 'sha256=' + createHmac('sha256', secret).update(`${timestamp}\n${nonce}\nPOST\n${requestPath}\n`).update(body).digest('hex');
      let request;
      let response = null;
      let timeoutGrace = null;
      let onData = null;
      let onEnd = null;
      let onResponseError = null;
      let settled = false;
      const cleanup = () => {
        if (timeoutGrace !== null) clearTimeout(timeoutGrace);
        timeoutGrace = null;
        if (request) {
          request.removeListener('timeout', onTimeout);
          request.removeListener('error', onRequestError);
        }
        if (response) {
          if (onData) response.removeListener('data', onData);
          if (onEnd) response.removeListener('end', onEnd);
          if (onResponseError) response.removeListener('error', onResponseError);
        }
      };
      const settle = (handler, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        handler(value);
      };
      const fail = error => settle(reject, error);
      const onRequestError = error => fail(error);
      const onTimeout = () => {
        if (settled || timeoutGrace !== null) return;
        timeoutGrace = setTimeout(() => {
          timeoutGrace = null;
          if (!settled) request.destroy(new Error('Quality retry control timed out'));
        }, 1500);
        if (typeof timeoutGrace.unref === 'function') timeoutGrace.unref();
      };
      request = transport.request(endpoint, { method: 'POST', timeout: 30000, headers: {
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        'x-media-codec-webhook-secret': secret, 'x-media-codec-webhook-timestamp': timestamp,
        'x-media-codec-webhook-nonce': nonce, 'x-media-codec-webhook-signature': signature,
      } }, incomingResponse => {
        response = incomingResponse;
        let data = '';
        onData = chunk => {
          if (settled) return;
          data += chunk;
          if (data.length > 8192) request.destroy(new Error('Retry response too large'));
        };
        onEnd = () => {
          if (response.statusCode !== 200) return fail(new Error(`Quality retry not admitted (HTTP ${response.statusCode})`));
          try { settle(resolve, JSON.parse(data)); } catch { fail(new Error('Invalid quality retry response')); }
        };
        onResponseError = error => fail(error);
        response.on('data', onData);
        response.once('end', onEnd);
        response.once('error', onResponseError);
      });
      request.once('timeout', onTimeout);
      request.once('error', onRequestError);
      request.end(body);
    });
    const plan = await requestPlan();
    const encoderPass = plan.mode === 'gpu-measure' || plan.mode === 'svt-av1' ? plan.mode : '';
    if (plan.mode !== undefined && !encoderPass) throw new Error('Unknown encoder pass');
    if (encoderPass ? plan.attempt !== 1 || plan.cq !== null || plan.parentRunId !== null
      : !Number.isInteger(plan.attempt) || plan.attempt < 1 || plan.attempt > 6
      || (plan.attempt === 1 ? plan.cq !== null || plan.parentRunId !== null
        : typeof plan.parentRunId !== 'string' || (plan.reanalysis === true
          ? plan.cq !== null
          : !Number.isFinite(plan.cq) || plan.cq < 18 || plan.cq > 41))) {
      throw new Error('Invalid bounded quality retry plan');
    }
    user.media_fidelity_encoder_pass = encoderPass;
    if (encoderPass) {
      delete user.media_fidelity_quality_retry;
      args.jobLog(`Media Fidelity encoder pass: ${encoderPass}`);
    } else {
      user.media_fidelity_quality_retry = JSON.stringify({ sourceFingerprint: fingerprint, attempt: plan.attempt, parentRunId: plan.parentRunId });
    }
    const result = await adaptiveBeforeQualityRetry(args);
    if (result.outputNumber === 1 && encoderPass) {
      // A pass may have analysed for a long time; honour a pause or a cancelled pass.
      const confirmed = await requestPlan();
      if (JSON.stringify(confirmed) !== JSON.stringify(plan)) throw new Error('Encoder pass changed during analysis');
      const current = await fs.promises.stat(sourcePath);
      if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ino !== stat.ino) throw new Error('Source changed during encoder pass analysis');
      const [low, high] = encoderPass === 'svt-av1' ? [10, 55] : [18, 42];
      if (!Number.isFinite(Number(user.qual)) || Number(user.qual) < low || Number(user.qual) > high) throw new Error('Encoder pass analysis returned an invalid quality setting');
      args.jobLog(`Media Fidelity encoder pass ${encoderPass}: quality ${user.qual}; encoding original source`);
    } else if (result.outputNumber === 1 && (plan.cq !== null || plan.reanalysis === true)) {
      // The analysis can take time; honour a pause or policy change before encoding.
      const confirmed = await requestPlan();
      if (JSON.stringify(confirmed) !== JSON.stringify(plan)) throw new Error('Quality retry plan changed during analysis');
      const current = await fs.promises.stat(sourcePath);
      if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ino !== stat.ino) throw new Error('Source changed during retry analysis');
      if (!Number.isFinite(Number(user.qual)) || Number(user.qual) < 18 || Number(user.qual) > 42 || (plan.cq !== null && Number(user.qual) < plan.cq)) throw new Error('Fresh sample analysis requires a different quality plan');
      // The platform verifies the exact dispatched CQ on receipt of the result.
      if (plan.cq !== null) user.qual = String(plan.cq);
      args.jobLog(`Media Fidelity quality retry ${plan.attempt}/6: CQ ${user.qual}; encoding original source`);
    }
    return result;
  } catch (error) {
    user.media_fidelity_failure_recorded = 'false';
    user.media_fidelity_failure_code = 'quality-retry-control-failed';
    user.media_fidelity_failure_stage = 'Kwaliteitspoging voorbereiden';
    user.media_fidelity_failure_detail = String(error.message || error);
    user.media_fidelity_failure_retryable = 'false';
    args.jobLog(`Media Fidelity retry stopped; source preserved: ${user.media_fidelity_failure_detail}`);
    return finish(4);
  }
};
