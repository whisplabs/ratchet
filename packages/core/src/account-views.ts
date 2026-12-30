import { Schema } from "effect";

import { WatchView } from "./views.js";

// Kept free of server code, because the dashboard ships these schemas to the browser.

export const AgentView = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  name: Schema.String,
  seenAt: Schema.NullOr(Schema.String),
  watches: Schema.Array(WatchView),
});

export const Overview = Schema.Struct({
  agents: Schema.Array(AgentView),
  person: Schema.Struct({
    avatarUrl: Schema.NullOr(Schema.String),
    login: Schema.String,
  }),
});
