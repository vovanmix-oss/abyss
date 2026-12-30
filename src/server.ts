import app from "./app.js";
import { initDatabase } from "./db.js";
import { initEmbeddings } from "./embeddings.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";

async function start(): Promise<void> {
  if (!process.env.ABYSS_API_KEY?.trim() && process.env.ABYSS_ALLOW_UNAUTHENTICATED_LOCAL !== "1") {
    throw new Error(
      "ABYSS_API_KEY is required. Set ABYSS_API_KEY or explicitly set ABYSS_ALLOW_UNAUTHENTICATED_LOCAL=1 for isolated local development."
    );
  }
  console.log("Initializing database...");
  await initDatabase();
  console.log("Initializing embedding model...");
  await initEmbeddings();
  app.listen(PORT, HOST, () => {
    console.log(`Abyss Data Engine running on ${HOST}:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
