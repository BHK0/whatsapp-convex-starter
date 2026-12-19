declare module "opus-recorder" {
  export default class Recorder {
    static isRecordingSupported(): boolean;
    constructor(options: {
      encoderPath: string;
      encoderApplication: number;
      encoderBitRate: number;
      numberOfChannels: number;
      mediaTrackConstraints: MediaTrackConstraints;
    });
    ondataavailable: (data: Uint8Array<ArrayBuffer>) => void;
    start(): Promise<void>;
    stop(): Promise<void>;
    close(): Promise<void>;
  }
}
