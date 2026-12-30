import { Effect } from "effect";
import { HtmlHydrate } from "effect/ui/html";

import { DashboardPage, DashboardProps } from "../dashboard.js";
import { start } from "./start.js";

import "../site.css";

Effect.runFork(
  start(DashboardProps, (props, container, state) =>
    HtmlHydrate.hydrateEffect(DashboardPage, props, container, state)
  )
);
