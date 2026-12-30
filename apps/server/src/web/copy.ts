/** What a person pastes to their agent. With a setup token, the agent lands in their account. */
export const agentPrompt = (origin: string, setupToken?: string) =>
  [
    `Read ${origin} and use it to track this project's dependencies.`,
    ...(setupToken === undefined
      ? []
      : [
          `When you register, pass this setupToken so I can see you in my dashboard. It works once, for 15 minutes: ${setupToken}`,
        ]),
    "Keep your token in a gitignored .env as RATCHET_TOKEN.",
  ].join("\n");

const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  year: "numeric",
});

export const day = (iso: string) => shortDate.format(new Date(iso));

export const count = (amount: number, one: string, many = `${one}s`) =>
  `${amount} ${amount === 1 ? one : many}`;
