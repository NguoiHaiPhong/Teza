import { encodeAnimatedGif, type GifFrameInput } from "./gifEncoder.ts";

self.onmessage = (event: MessageEvent<GifFrameInput[]>) => {
  const bytes = encodeAnimatedGif(event.data);
  self.postMessage(bytes, { transfer: [bytes.buffer] });
};
