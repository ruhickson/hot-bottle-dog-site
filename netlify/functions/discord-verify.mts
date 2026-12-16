/**
 * Hot Bottle Dog — Discord Humanity Test Verification Function
 *
 * Served at: https://hotbottledog.com/api/discord-verify
 * Zero external dependencies — uses standard Web Crypto Ed25519 + Fetch API.
 *
 * Required Netlify Site Environment Variables (scoped to Functions):
 *   DISCORD_PUBLIC_KEY  — Application Ed25519 verify_key from Discord
 *   DISCORD_BOT_TOKEN   — Bot token for creator-bot
 */

const DISCORD_GUILD_ID = "1558263884216012830";
const PLAYTESTER_ROLE_ID = "1558267903340585012";
const BALLER_ROLE_ID = "1582652797067137065";
const MOD_ROLE_ID = "1558267902090547320";
const ADMIN_ROLE_ID = "1558267515816378391";
const SERVER_OWNER_ID = "1364739321088708729";

const InteractionType = {
  PING: 1,
  MESSAGE_COMPONENT: 3,
  MODAL_SUBMIT: 5,
};

const InteractionResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  MODAL: 9,
};

const EPHEMERAL_FLAG = 1 << 6; // 64

export const CHALLENGES = [
  {
    id: "logo_animal",
    question: "What animal is inside the bottle in our logo?",
    placeholder: "e.g. cat, dog, bird...",
    answers: ["dog", "puppy", "pup", "doggy", "hound", "a dog"],
  },
  {
    id: "studio_finish",
    question: "Finish the studio name: Hot Bottle ___",
    placeholder: "One word...",
    answers: ["dog"],
  },
  {
    id: "math_4_3",
    question: "What is 4 + 3? (type the number)",
    placeholder: "Type a single number",
    answers: ["7", "seven"],
  },
  {
    id: "math_9_4",
    question: "What is 9 - 4? (type the number)",
    placeholder: "Type a single number",
    answers: ["5", "five"],
  },
  {
    id: "math_6_2",
    question: "What is 6 + 2? (type the number)",
    placeholder: "Type a single number",
    answers: ["8", "eight"],
  },
  {
    id: "math_10_3",
    question: "What is 10 - 3? (type the number)",
    placeholder: "Type a single number",
    answers: ["7", "seven"],
  },
  {
    id: "rev_dog",
    question: "Type the word DOG backwards",
    placeholder: "Three letters...",
    answers: ["god"],
  },
  {
    id: "rev_ball",
    question: "Type the word BALL backwards",
    placeholder: "Four letters...",
    answers: ["llab"],
  },
  {
    id: "game_name",
    question: "What is our snooker puzzle game called?",
    placeholder: "Starts with B...",
    answers: ["ballout", "ball out", "ballout!", "ballout: soundest"],
  },
  {
    id: "dog_legs",
    question: "How many legs does a dog usually have?",
    placeholder: "Type a number",
    answers: ["4", "four"],
  },
];

function getEnvVar(name: string): string | undefined {
  const netlifyGlobal = (globalThis as { Netlify?: { env?: { get(k: string): string | undefined } } }).Netlify;
  return netlifyGlobal?.env?.get(name);
}

function hexToUint8Array(hex: string | null): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function verifyDiscordSignature(
  rawBody: string,
  signatureHex: string | null,
  timestamp: string | null,
  publicKeyHex: string
): Promise<boolean> {
  const sigBytes = hexToUint8Array(signatureHex);
  const keyBytes = hexToUint8Array(publicKeyHex);
  if (!sigBytes || !keyBytes || !timestamp) return false;

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify("Ed25519", cryptoKey, sigBytes, message);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "signature_verify_error",
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return false;
  }
}

function pickRandomChallenge() {
  const rand = new Uint32Array(1);
  crypto.getRandomValues(rand);
  return CHALLENGES[rand[0] % CHALLENGES.length];
}

function normalizeAnswer(input: unknown): string {
  return String(input || "")
    .trim()
    .toLowerCase()
    .replace(/[.,!?'"`]+$/g, "")
    .replace(/\s+/g, " ");
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function ephemeralMessage(content: string): Response {
  return jsonResponse({
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      content,
      flags: EPHEMERAL_FLAG,
    },
  });
}

function extractModalAnswer(interaction: {
  data?: { components?: Array<{ components?: Array<{ custom_id?: string; value?: string }> }> };
}): string {
  const rows = interaction.data?.components || [];
  for (const row of rows) {
    for (const comp of row.components || []) {
      if (comp.custom_id === "humanity_answer") {
        return comp.value ?? "";
      }
    }
  }
  return "";
}

const GATE_CLOSED_MESSAGE =
  "🚪 **The Hot Bottle Dog doors are opening soon!**\n" +
  "Hang tight right here in `#welcome-and-rules` — as soon as we open, you'll be able to take the Humanity Test and jump into the server.";

async function isGateOpen(botToken: string, channelId: string | undefined): Promise<boolean> {
  if (getEnvVar("VERIFICATION_OPEN")?.toLowerCase() === "false") {
    return false;
  }
  if (!channelId) return true;
  try {
    const res = await fetch(
      `https://discord.com/api/v10/channels/${channelId}/messages?limit=10`,
      { headers: { Authorization: `Bot ${botToken}` } }
    );
    if (!res.ok) return true;
    const messages = (await res.json()) as Array<{
      components?: Array<{
        components?: Array<{ custom_id?: string; disabled?: boolean }>;
      }>;
    }>;
    for (const msg of messages) {
      for (const row of msg.components || []) {
        for (const comp of row.components || []) {
          if (comp.custom_id === "hbd_verify_start" && !comp.disabled) {
            return true;
          }
          if (comp.custom_id === "hbd_verify_locked") {
            return false;
          }
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}

async function grantPlaytesterRole(botToken: string, guildId: string, userId: string): Promise<void> {
  const url = `https://discord.com/api/v10/guilds/${guildId}/members/${userId}/roles/${PLAYTESTER_ROLE_ID}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${botToken}`,
      "X-Audit-Log-Reason": "Passed Humanity Test in #welcome-and-rules",
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Discord role grant failed (${res.status}): ${body}`);
  }
}

export default async (req: Request): Promise<Response> => {
  if (req.method === "GET") {
    return jsonResponse({
      service: "hot-bottle-dog-discord-verify",
      status: "ok",
    });
  }

  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const publicKey = getEnvVar("DISCORD_PUBLIC_KEY");
  const botToken = getEnvVar("DISCORD_BOT_TOKEN");
  if (!publicKey || !botToken) {
    console.error(JSON.stringify({ event: "missing_env_vars" }));
    return new Response("Server Misconfigured", { status: 500 });
  }

  const signature = req.headers.get("X-Signature-Ed25519");
  const timestamp = req.headers.get("X-Signature-Timestamp");
  const rawBody = await req.text();

  const isValid = await verifyDiscordSignature(rawBody, signature, timestamp, publicKey);
  if (!isValid) {
    console.warn(JSON.stringify({ event: "invalid_signature" }));
    return new Response("Invalid request signature", { status: 401 });
  }

  let interaction: {
    type?: number;
    guild_id?: string;
    channel_id?: string;
    member?: { user?: { id?: string }; roles?: string[] };
    user?: { id?: string };
    data?: {
      custom_id?: string;
      components?: Array<{ components?: Array<{ custom_id?: string; value?: string }> }>;
    };
  };
  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  // 1. Discord Endpoint Verification Ping
  if (interaction.type === InteractionType.PING) {
    console.log(JSON.stringify({ event: "discord_ping" }));
    return jsonResponse({ type: InteractionResponseType.PONG });
  }

  const guildId = interaction.guild_id || "";
  const member = interaction.member;
  const userId = member?.user?.id || interaction.user?.id || "";
  const memberRoles = new Set(member?.roles || []);

  if (guildId !== DISCORD_GUILD_ID) {
    return ephemeralMessage("This verification button is only active on the Hot Bottle Dog server.");
  }

  const verifiedRoles = [PLAYTESTER_ROLE_ID, BALLER_ROLE_ID, MOD_ROLE_ID, ADMIN_ROLE_ID];
  const isOwner = userId === SERVER_OWNER_ID;
  const isAlreadyVerified = isOwner || verifiedRoles.some((r) => memberRoles.has(r));

  // 2. Button click: "Pass Humanity Test" (or locked button)
  if (
    interaction.type === InteractionType.MESSAGE_COMPONENT &&
    (interaction.data?.custom_id === "hbd_verify_start" ||
      interaction.data?.custom_id === "hbd_verify_locked")
  ) {
    if (isAlreadyVerified) {
      console.log(JSON.stringify({ event: "verify_already_verified", userId }));
      return ephemeralMessage(
        "✅ You're already verified! Jump into `#introductions`, `#lounge`, or `#ballout-chat`."
      );
    }

    if (
      interaction.data?.custom_id === "hbd_verify_locked" ||
      !(await isGateOpen(botToken, interaction.channel_id))
    ) {
      console.log(JSON.stringify({ event: "verify_blocked_gate_closed", userId }));
      return ephemeralMessage(GATE_CLOSED_MESSAGE);
    }

    const challenge = pickRandomChallenge();
    console.log(
      JSON.stringify({
        event: "verify_modal_opened",
        userId,
        challengeId: challenge.id,
      })
    );

    return jsonResponse({
      type: InteractionResponseType.MODAL,
      data: {
        custom_id: `hbd_verify_modal:${challenge.id}`,
        title: "🐾 Hot Bottle Dog — Humanity Test",
        components: [
          {
            type: 1, // Action Row
            components: [
              {
                type: 4, // Text Input
                custom_id: "humanity_answer",
                label: challenge.question,
                style: 1, // Short
                min_length: 1,
                max_length: 40,
                required: true,
                placeholder: challenge.placeholder,
              },
            ],
          },
        ],
      },
    });
  }

  // 3. Modal Submit: Validate answer & assign Playtester role
  if (
    interaction.type === InteractionType.MODAL_SUBMIT &&
    interaction.data?.custom_id?.startsWith("hbd_verify_modal:")
  ) {
    if (isAlreadyVerified) {
      return ephemeralMessage("✅ You're already verified! No need to take the test again.");
    }

    if (!(await isGateOpen(botToken, interaction.channel_id))) {
      console.log(JSON.stringify({ event: "verify_submit_blocked_gate_closed", userId }));
      return ephemeralMessage(GATE_CLOSED_MESSAGE);
    }

    const challengeId = interaction.data.custom_id.slice("hbd_verify_modal:".length);
    const challenge = CHALLENGES.find((c) => c.id === challengeId);
    if (!challenge) {
      return ephemeralMessage(
        "⚠️ That test expired — please click **🤖 Pass Humanity Test** again!"
      );
    }

    const answer = normalizeAnswer(extractModalAnswer(interaction));
    if (!challenge.answers.includes(answer)) {
      console.log(
        JSON.stringify({
          event: "verify_failed",
          userId,
          challengeId,
          answerLength: answer.length,
        })
      );
      return ephemeralMessage(
        "❌ Not quite! Click **🤖 Pass Humanity Test** again to try a fresh question."
      );
    }

    try {
      await grantPlaytesterRole(botToken, guildId, userId);
      console.log(
        JSON.stringify({
          event: "verify_passed",
          userId,
          challengeId,
          roleId: PLAYTESTER_ROLE_ID,
        })
      );
      return ephemeralMessage(
        "🎉 **Humanity confirmed!** You now have the **Playtester** role and can see the server.\n" +
          "Say hi in `#introductions`, hang out in `#lounge`, or jump straight into `#ballout-chat` & `#endurance-mode`!"
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "role_grant_error",
          userId,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return ephemeralMessage(
        "⚠️ You passed the test, but I hit a snag assigning your role. Please ping an **Admin** or **Mod**!"
      );
    }
  }

  return ephemeralMessage("Unknown interaction.");
};

export const config = {
  path: "/api/discord-verify",
  method: ["GET", "POST"],
};
