import type { Row, Store } from './store.js';

export type User = { id: string; email: string };
export type Env = {
  Variables: { store: Store; user: User | undefined; requestId: string;
    agentActor: { agent: Row; key: Row; workspace: Row; checklists: boolean } | undefined };
};
