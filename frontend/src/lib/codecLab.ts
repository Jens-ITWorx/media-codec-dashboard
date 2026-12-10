export type CodecLabMetric = {
  value: number;
  implementation: string;
  version?: string | null;
  model?: string | null;
};

type CodecLabTool = {
  implementation: string;
  version: string;
  build?: string | null;
  hardwareAccelerated?: boolean;
};

// The read payload mirrors the version 1 Codec Lab experiment schema in docs/schemas.
export type CodecLabExperiment = {
  schemaVersion: 1;
  experimentId: string;
  createdAt: string;
  sample: {
    id: string;
    sha256: string;
    durationSeconds: number;
    width: number;
    height: number;
    frameRate: number;
    bitDepth: number;
    dynamicRange: string;
    license?: string | null;
    sourceUri?: string | null;
  };
  encoder: CodecLabTool & { codec: string; arguments: string[] };
  decoder: CodecLabTool;
  output: {
    sha256: string;
    sizeBytes: number;
    bitrateBitsPerSecond: number;
    container: string;
    pixelFormat: string;
    bitDepth: number;
    streamIntegrityPassed?: boolean;
    hdrMetadataPassed?: boolean | null;
  };
  metrics: {
    encodeSeconds: number;
    encodeFps?: number | null;
    decodeSeconds: number;
    decodeFps?: number | null;
    vmaf?: CodecLabMetric | null;
    xpsnr?: CodecLabMetric | null;
    psnr?: CodecLabMetric | null;
    ssim?: CodecLabMetric | null;
    peakRamBytes?: number | null;
    peakVramBytes?: number | null;
  };
  environment: {
    os: string;
    architecture: string;
    cpu?: string | null;
    gpu?: string | null;
    gpuDriver?: string | null;
    toolchain?: string | null;
  };
  notes?: string | null;
};
