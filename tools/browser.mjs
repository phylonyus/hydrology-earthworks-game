// Headless Chromium for the dev tools. By default it renders and computes on the real GPU
// (WebGPU and WebGL); SOFTWARE=1 uses SwiftShader instead, for machines without one.
import { chromium } from "playwright";

export function launchBrowser() {
  if (process.env.SOFTWARE) {
    return chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"] });
  }
  return chromium.launch({
    channel: "chromium",
    headless: true,
    args: ["--enable-unsafe-webgpu", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
  });
}
