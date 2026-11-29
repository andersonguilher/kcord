import { describe, expect, it } from "vitest";
import { screenEncodingFor, screenStartBitrateKbps, withVideoStartBitrate } from "../src/lib/media.ts";

const sdp = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;

const answer = sdp(
  "v=0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "a=rtpmap:111 opus/48000/2",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97 102",
  "a=rtpmap:96 VP8/90000",
  "a=rtcp-fb:96 nack",
  "a=rtpmap:97 rtx/90000",
  "a=fmtp:97 apt=96",
  "a=rtpmap:102 H264/90000",
  "a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1",
);

describe("screen share starting bitrate", () => {
  it("starts at half of the ceiling, never above 3 Mbps", () => {
    expect(screenStartBitrateKbps(screenEncodingFor("games", "sd", 60))).toBe(2250);
    expect(screenStartBitrateKbps(screenEncodingFor("games", "hd", 60))).toBe(3000);
    expect(screenStartBitrateKbps(screenEncodingFor("text", "sd", 5))).toBe(750);
  });

  it("marks every video codec, adding a parameter line where there is none", () => {
    expect(withVideoStartBitrate(answer, 2250)).toBe(sdp(
      "v=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=rtpmap:111 opus/48000/2",
      "a=fmtp:111 minptime=10;useinbandfec=1",
      "m=video 9 UDP/TLS/RTP/SAVPF 96 97 102",
      "a=rtpmap:96 VP8/90000",
      "a=fmtp:96 x-google-start-bitrate=2250",
      "a=rtcp-fb:96 nack",
      "a=rtpmap:97 rtx/90000",
      "a=fmtp:97 apt=96",
      "a=rtpmap:102 H264/90000",
      "a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;x-google-start-bitrate=2250",
    ));
  });

  it("does not add the parameter twice", () => {
    const once = withVideoStartBitrate(answer, 2250);
    expect(withVideoStartBitrate(once, 2250)).toBe(once);
  });

  it("leaves a voice-only description untouched", () => {
    const voice = sdp("v=0", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=rtpmap:111 opus/48000/2");
    expect(withVideoStartBitrate(voice, 2250)).toBe(voice);
  });
});
