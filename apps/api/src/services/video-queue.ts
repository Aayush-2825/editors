import { Queue, type ConnectionOptions } from "bullmq";

export const VIDEO_TRANSCODE_QUEUE_NAME = "video-transcode" as const;

export interface VideoTranscodeJobPayload {
  workspaceId: string;
  assetId: string;
  versionId: string;
  originalObjectKey: string;
  previewPrefix: string;
}

export interface VideoQueueHandle {
  enqueueTranscode(payload: VideoTranscodeJobPayload): Promise<void>;
  close(): Promise<void>;
}

export function createBullmqVideoQueue(
  connection: ConnectionOptions,
): VideoQueueHandle {
  const queue = new Queue<VideoTranscodeJobPayload>(VIDEO_TRANSCODE_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 5_000,
      },
      removeOnComplete: 200,
      removeOnFail: 500,
    },
  });

  return {
    async enqueueTranscode(payload) {
      await queue.add("transcode", payload);
    },
    async close() {
      await queue.close();
    },
  };
}
