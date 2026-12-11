#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { loadConfig } from './config.ts';
import { SERVER_NAME, createServer } from './server.ts';

// stdout carries the MCP protocol: everything human-readable goes to stderr.
const config = loadConfig();
for (const warning of config.warnings) console.error(`[${SERVER_NAME}] ${warning}`);

serveStdio(() => createServer({ config }), {
  onerror: (error) => console.error(`[${SERVER_NAME}]`, error.message),
});
