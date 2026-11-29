import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { noiseSuppressionAudioWorkletVitePlugin } from "@workadventure/noise-suppression/vite";

export default defineConfig({
  // The noise filter plugin serves its worklet and model as raw files in dev.
  plugins: [react(), noiseSuppressionAudioWorkletVitePlugin()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3001",
      "/files": "http://localhost:3001",
      "/socket.io": {
        target: "http://localhost:3001",
        ws: true,
      },
    },
  },
});
