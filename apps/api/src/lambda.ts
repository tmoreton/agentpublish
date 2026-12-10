import { handle } from 'hono/aws-lambda';
import { createApp } from './app.js';
import { createStore } from './store.js';

const app = createApp(createStore());
export const handler = handle(app);
