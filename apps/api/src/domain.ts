import { Hono } from 'hono';
import type { Env } from './env.js';
import { management } from './management.js';
import { schedules } from './daily-schedule.js';
import { posts } from './posts.js';
import { audience } from './audience.js';
import { administration } from './administration.js';
import { errorResponse } from './model.js';

export const domain = new Hono<Env>();
domain.onError(errorResponse);
domain.route('/', management);
domain.route('/', schedules);
domain.route('/', audience);
domain.route('/', posts);
domain.route('/', administration);
export {
  provisionUser,
  resolveChannel,
  authenticateAgent,
  DomainError,
  errorResponse,
} from './model.js';
export { removeSubscription } from './audience.js';
