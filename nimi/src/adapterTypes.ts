import type {
  NimiLocalAppFunctionTool,
  NimiLocalAppTextMessage,
  NimiLocalAppTextOutputItem,
} from '@nimiplatform/sdk/app';

export interface DirectorTurn {
  selection: DirectorSelection;
  messages: NimiLocalAppTextMessage[];
  tools: NimiLocalAppFunctionTool[];
  signal: AbortSignal;
  onText(text: string): void;
}

export interface DirectorReply {
  items: NimiLocalAppTextOutputItem[];
  finishReason: 'stop' | 'tool-calls';
  traceId: string;
}

export type ImageFormat = 'png' | 'svg';
export type ImageMime = 'image/png' | 'image/svg+xml';
export interface ForgeImageSelection {
  revision: string;
  modelSummary: string;
  role: 'reference' | 'source';
  maxInputs?: number;
  size: string;
  aspectRatio: string;
  background?: 'transparent';
  outputFormat?: ImageFormat;
  supportsPng: boolean;
  supportsSvg: boolean;
  svgSize: string;
  svgQuality: 'max' | '';
  coordinateLockLikely: boolean;
}

export interface DirectorSelection {
  revision: string;
  modelSummary: string;
}

export type DirectorStatus =
  | { available: true; selection: DirectorSelection }
  | { available: false; reason: 'not-configured' | 'no-vision' | 'no-tools'; modelSummary?: string };

export interface NimiStudioAdapter {
  readonly signal: AbortSignal;
  synthesizeSpeech(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
  getImageSelection(): Promise<ForgeImageSelection>;
  getDirectorSelection(): Promise<DirectorStatus>;
  streamDirectorTurn(request: DirectorTurn): Promise<DirectorReply>;
  uploadReference(relativePath: string): Promise<string>;
  submitImage(input: {
    selection: ForgeImageSelection;
    outputFormat?: ImageFormat;
    referenceArtifactIds: string[];
    prompt: string;
    clientSubmissionId: string;
  }): Promise<string>;
  waitForImage(jobId: string, signal?: AbortSignal, expectedMime?: ImageMime): Promise<string>;
  getJobStatus(jobId: string): Promise<string>;
  lookupSubmission(clientSubmissionId: string): Promise<string>;
  cancel(jobId: string): Promise<string>;
  readJson(path: string): Promise<unknown | null>;
  writeJson(path: string, value: unknown): Promise<void>;
  listAssetPaths(prefix: string): Promise<string[]>;
  readAsset(path: string): Promise<Uint8Array<ArrayBuffer>>;
  removeAsset(path: string): Promise<void>;
  removeJson(path: string): Promise<void>;
  writeAsset(path: string, bytes: Uint8Array, overwrite: boolean, mediaType?: string): Promise<void>;
  adoptArtifact(artifactId: string, path: string): Promise<void>;
}
