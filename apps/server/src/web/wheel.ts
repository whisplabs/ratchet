import type { Html } from "effect/ui/html";

const TEETH = 12;
const STEP = 360 / TEETH;
const SIZE = 1000;
const CENTER = SIZE / 2;
const TIP = 490;
const ROOT = 412;
const HUB = 196;

const at = (radius: number, degrees: number) => {
  const angle = (degrees * Math.PI) / 180;

  return `${(CENTER + radius * Math.cos(angle)).toFixed(1)} ${(CENTER - radius * Math.sin(angle)).toFixed(1)}`;
};

/** Each tooth has a radial face and a long bowed back, so the wheel can only turn one way. */
const rim = Array.from({ length: TEETH }, (_, tooth) => {
  const face = 180 + STEP / 2 + tooth * STEP;

  return `${tooth === 0 ? "M" : "L"}${at(ROOT, face)} L${at(TIP, face)} Q${at(((TIP + ROOT) / 2) * 1.03, face + STEP * 0.55)} ${at(ROOT, face + STEP)}`;
}).join(" ");

/** The catch. It rests against the face of one tooth and slides over the backs of the others. */
const PAWL = "M88 588 L28 566 L-150 268 A38 38 0 0 1 -84 230 Z";

/** Slots this far past the pawl are out of sight, so their next name can go up. */
const PASSED = 6;

export interface Release {
  readonly name: string;
  readonly provider: string;
  readonly version: string;
}

export const releaseAt = (releases: readonly Release[], turn: number) =>
  releases.length === 0 ? undefined : releases[turn % releases.length];

/**
 * The ratchet from the logo, turned one tooth per release. The name beside the pawl is the one
 * shown in the hub. `turn` only ever grows, like a real one.
 */
export const wheel = <M>(
  h: Html.H<M>,
  releases: readonly Release[],
  turn: number
) => {
  const current = releaseAt(releases, turn);

  return h.svg
    .attrs({
      "aria-hidden": "true",
      class: "wheel",
      viewBox: `-90 -60 ${SIZE + 100} ${SIZE + 70}`,
    })
    .children(
      h.g
        .class("wheel-turns")
        .style({ transform: `rotate(${-turn * STEP}deg)` })
        .children(
          h.path.attrs({ class: "wheel-rim", d: rim }),
          h.circle.attrs({
            class: "wheel-hub",
            cx: String(CENTER),
            cy: String(CENTER),
            r: String(HUB),
          }),
          // One label per tooth. Slot n comes to the pawl on turn n, then on every full circle after it.
          ...Array.from({ length: TEETH }, (_, slot) => {
            const lap = Math.ceil((turn - slot - PASSED) / TEETH);
            const release = releaseAt(releases, slot + Math.max(lap, 0) * TEETH);

            return h.g
              .key(`slot-${slot}`)
              .attrs({ transform: `rotate(${slot * STEP} ${CENTER} ${CENTER})` })
              .children(
                h.svgText
                  .attrs({
                    class:
                      slot === turn % TEETH
                        ? "wheel-name wheel-name-current"
                        : "wheel-name",
                    dy: "0.35em",
                    x: String(CENTER - ROOT + 44),
                    y: String(CENTER),
                  })
                  .children(release?.name ?? "")
              );
          })
        ),
      h.g
        .key(`pawl-${turn}`)
        .class(turn === 0 ? "wheel-pawl" : "wheel-pawl wheel-pawl-drops")
        .children(
          h.path.attrs({ class: "wheel-gap", d: PAWL }),
          h.path.attrs({ class: "wheel-pawl-arm", d: PAWL })
        ),
      h.svgText
        .attrs({
          class: "wheel-version",
          dy: "0.18em",
          "text-anchor": "middle",
          x: String(CENTER),
          y: String(CENTER),
        })
        .children(current?.version ?? ""),
      h.svgText
        .attrs({
          class: "wheel-label",
          "text-anchor": "middle",
          x: String(CENTER),
          y: String(CENTER + 74),
        })
        .children(current?.name ?? "")
    );
};

export const mark = <M>(h: Html.H<M>) =>
  h.img.attrs({ alt: "", class: "mark", height: "32", src: "/favicon.svg", width: "32" });
