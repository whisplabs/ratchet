import { Schema } from "effect";

import { Bump } from "./version.js";

export const WatchView = Schema.Struct({
  behind: Schema.NullOr(Bump).annotate({
    description:
      "Size of the upgrade from current to latest. none means up to date, null means no current version is set.",
  }),
  checkedAt: Schema.NullOr(Schema.String),
  current: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  includePrereleases: Schema.Boolean,
  latest: Schema.NullOr(Schema.String),
  ref: Schema.String,
  versionPrefix: Schema.String,
});
