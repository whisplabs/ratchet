import { Schema } from "effect";

export const ROOT_ID = "app";
export const HANDOFF_ID = "app-state";

/** What the server puts in the page so the browser can continue from the same state. */
export const handoffOf = <Props extends Schema.Constraint>(props: Props) =>
  Schema.fromJsonString(
    Schema.Struct({
      props,
      state: Schema.Record(Schema.String, Schema.Unknown),
    })
  );
