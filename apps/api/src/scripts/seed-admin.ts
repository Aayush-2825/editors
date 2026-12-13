import { createAuth } from "@repo/auth";
import {
  createDb,
  eq,
  users,
  writeAuditLog,
} from "@repo/db";
import { createGlobalRepo } from "@repo/db/global";
import { loadApiEnv } from "../env.js";

const DEFAULT_ADMIN_EMAIL = "admin@studioops.local";
const DEFAULT_ADMIN_PASSWORD = "StudioAdmin!2026";
const DEFAULT_ADMIN_NAME = "Platform Admin";

async function main() {
  const env = loadApiEnv();

  if (env.nodeEnv === "production" && process.env.ALLOW_ADMIN_SEED !== "true") {
    throw new Error(
      "Refusing to run dev admin seed in production without ALLOW_ADMIN_SEED=true.",
    );
  }

  if (!env.betterAuthSecret || env.betterAuthSecret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET must be set (>= 32 chars). Ensure root .env is loaded.",
    );
  }

  const email = (process.env.SEED_ADMIN_EMAIL ?? DEFAULT_ADMIN_EMAIL)
    .trim()
    .toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? DEFAULT_ADMIN_PASSWORD;
  const name = (process.env.SEED_ADMIN_NAME ?? DEFAULT_ADMIN_NAME).trim();

  if (password.length < 12) {
    throw new Error("SEED_ADMIN_PASSWORD must be at least 12 characters.");
  }

  const handle = createDb(env.databaseUrl);
  const globalRepo = createGlobalRepo(handle.db);

  try {
    const auth = createAuth({
      db: handle.db,
      secret: env.betterAuthSecret,
      baseURL: env.betterAuthUrl,
      appURL: env.appUrl,
      rootDomain: env.rootDomain,
      appDomain: env.appDomain,
      realtimeDomain: env.realtimeDomain,
      nodeEnv: env.nodeEnv,
      rateLimitEnabled: false,
      allowPublicSignUp: true,
      requireEmailVerification: false,
      sendEmail: async () => {},
    });

    const [existingUser] = await globalRepo
      .select({
        id: users.id,
        email: users.email,
        isPlatformAdmin: users.isPlatformAdmin,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    let adminUserId: string;

    if (existingUser) {
      adminUserId = existingUser.id;
      await globalRepo
        .update(users)
        .set({
          name,
          isPlatformAdmin: true,
          emailVerified: true,
          deletedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, adminUserId));

      console.log(`Updated existing platform admin: ${email}`);
    } else {
      const signUpResult = await auth.api.signUpEmail({
        body: {
          name,
          email,
          password,
        },
      });

      adminUserId = signUpResult.user.id;
      await globalRepo
        .update(users)
        .set({
          isPlatformAdmin: true,
          emailVerified: true,
          updatedAt: new Date(),
        })
        .where(eq(users.id, adminUserId));

      await writeAuditLog(globalRepo, {
        actorUserId: adminUserId,
        action: "platform.admin_seeded",
        targetType: "user",
        targetId: adminUserId,
      });

      console.log(`Seeded platform admin: ${email}`);
    }
  } finally {
    await handle.close();
  }
}

main().catch((err: unknown) => {
  console.error("Failed to seed platform admin:", err);
  process.exit(1);
});
