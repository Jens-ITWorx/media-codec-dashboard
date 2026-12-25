const assert = require("node:assert/strict");
const test = require("node:test");

const { alignNvidiaHardwareRouting, hasNvidiaHardwareRouting } = require("./install-preservation-flow");

// The worker routing as installed on the server before 2026.35 (same ids and shape as the live Flows).
function routingFixture(encoderCheck = "hevc_nvenc") {
  const plugin = (id, pluginName, inputsDB = {}) => ({ id, pluginName, inputsDB });
  return {
    name: "test",
    flowPlugins: [
      plugin("BviieGXi5", "checkFlowVariable", { variable: "{{args.workerType}}", value: "transcodegpu" }),
      plugin("xAeeT9e66", "checkFlowVariable", { variable: "{{args.nodeHardwareType}}", value: "qsv,-" }),
      plugin("l0b40YBa-", "checkNodeHardwareEncoder", { hardwareEncoder: "av1_vaapi" }),
      plugin("7C0uwPJUI", "comment"),
      plugin("nvhiecc42", "ffmpegCommandSetVideoEncoder", { outputCodec: "av1", hardwareType: "qsv" }),
      plugin("2mA1B19I3", "ffmpegCommandCustomArguments", { inputArguments: "-hwaccel qsv", outputArguments: "-global_quality {{{args.variables.user.qual}}}" }),
      plugin("y3jB07izx", "checkFlowVariable", { variable: "{{args.nodeHardwareType}}", value: "nvenc,-" }),
      plugin("Np8IKYx6p", "checkNodeHardwareEncoder", { hardwareEncoder: encoderCheck }),
      plugin("mNvrCpnHU", "comment"),
      plugin("-zbbFD_c8", "ffmpegCommandSetVideoEncoder", { outputCodec: "av1", hardwareType: "nvenc" }),
      plugin("t8fL-qwYx", "ffmpegCommandCustomArguments", { inputArguments: "-hwaccel cuda", outputArguments: "-cq {{{args.variables.user.qual}}}" }),
      plugin("gYh9447IH", "failFlow"),
      plugin("5sziHU00e", "ffmpegCommandSetContainer"),
    ],
    flowEdges: [
      ["BviieGXi5", "1", "xAeeT9e66"], ["xAeeT9e66", "1", "l0b40YBa-"], ["xAeeT9e66", "2", "y3jB07izx"],
      ["l0b40YBa-", "1", "7C0uwPJUI"], ["l0b40YBa-", "2", "y3jB07izx"], ["7C0uwPJUI", "1", "nvhiecc42"],
      ["nvhiecc42", "1", "2mA1B19I3"], ["2mA1B19I3", "1", "5sziHU00e"], ["y3jB07izx", "1", "Np8IKYx6p"],
      ["y3jB07izx", "2", "gYh9447IH"], ["Np8IKYx6p", "1", "mNvrCpnHU"], ["Np8IKYx6p", "2", "gYh9447IH"],
      ["mNvrCpnHU", "1", "-zbbFD_c8"], ["-zbbFD_c8", "1", "t8fL-qwYx"], ["t8fL-qwYx", "1", "5sziHU00e"],
    ].map(([source, sourceHandle, target], index) => ({ id: `e${index}`, source, sourceHandle, target, targetHandle: null })),
  };
}

const edges = flow => flow.flowEdges.map(edge => `${edge.source}:${edge.sourceHandle}>${edge.target}`).sort();

test("the GPU worker goes straight to the NVENC check, which now checks av1_nvenc", () => {
  const flow = alignNvidiaHardwareRouting(routingFixture());
  const ids = flow.flowPlugins.map(plugin => plugin.id);
  for (const removed of ["xAeeT9e66", "l0b40YBa-", "7C0uwPJUI", "nvhiecc42", "2mA1B19I3"]) assert.ok(!ids.includes(removed), removed);
  assert.deepEqual(edges(flow), [
    "-zbbFD_c8:1>t8fL-qwYx", "BviieGXi5:1>y3jB07izx", "Np8IKYx6p:1>mNvrCpnHU", "Np8IKYx6p:2>gYh9447IH",
    "mNvrCpnHU:1>-zbbFD_c8", "t8fL-qwYx:1>5sziHU00e", "y3jB07izx:1>Np8IKYx6p", "y3jB07izx:2>gYh9447IH",
  ]);
  assert.equal(flow.flowPlugins.find(plugin => plugin.id === "Np8IKYx6p").inputsDB.hardwareEncoder, "av1_nvenc");
  assert.equal(flow.flowEdges.find(edge => edge.source === "BviieGXi5").id, "e0");
  assert.equal(hasNvidiaHardwareRouting(flow), true);
  assert.equal(hasNvidiaHardwareRouting(routingFixture()), false);
});

test("the routing upgrade is idempotent and also fixes a Flow that already checked av1_nvenc", () => {
  const once = alignNvidiaHardwareRouting(routingFixture());
  assert.deepEqual(alignNvidiaHardwareRouting(structuredClone(once)), once);
  assert.deepEqual(alignNvidiaHardwareRouting(routingFixture("av1_nvenc")), once);
});

test("an Intel branch of another shape, or an extra entry into it, is refused untouched", () => {
  const changedArgs = routingFixture();
  changedArgs.flowPlugins.find(plugin => plugin.id === "2mA1B19I3").inputsDB.inputArguments = "";
  assert.throws(() => alignNvidiaHardwareRouting(changedArgs), /not in the expected state/);
  const extraEntry = routingFixture();
  extraEntry.flowEdges.push({ id: "x", source: "gYh9447IH", sourceHandle: "1", target: "nvhiecc42", targetHandle: null });
  assert.throws(() => alignNvidiaHardwareRouting(extraEntry), /not in the expected state/);
  const otherEncoder = routingFixture("h264_nvenc");
  assert.throws(() => alignNvidiaHardwareRouting(otherEncoder), /not in the expected state/);
  const leftoverVaapi = alignNvidiaHardwareRouting(routingFixture());
  leftoverVaapi.flowPlugins.push({ id: "v", pluginName: "checkNodeHardwareEncoder", inputsDB: { hardwareEncoder: "hevc_vaapi" } });
  assert.throws(() => alignNvidiaHardwareRouting(leftoverVaapi), /not in the expected state/);
  assert.equal(hasNvidiaHardwareRouting(leftoverVaapi), false);
});
