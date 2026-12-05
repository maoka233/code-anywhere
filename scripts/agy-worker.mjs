#!/usr/bin/env node
/** Shared lifetime supervision; native agy still owns all agent execution. */
import {superviseNative} from './native-process-worker.mjs';
await superviseNative(process.argv[2],process.argv.slice(3));
