#!/usr/bin/env node
import { HotspotStudio } from "../dist/studio.js";
import { HotspotMcpServer } from "../dist/mcp/server.js";

const modeArg = process.argv.find((a) => a.startsWith("--mode="));
const mode = modeArg ? modeArg.split("=")[1] : "agent";
const dataHomeArg = process.argv.find((a) => a.startsWith("--data-home="));
const dataHome = dataHomeArg ? dataHomeArg.split("=")[1] : undefined;

const studio = new HotspotStudio({ dataHome });
const server = new HotspotMcpServer(studio, mode);
server.serveStdio();
