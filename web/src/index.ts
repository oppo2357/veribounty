import { createAppServer, loadConfigFromEnv } from "./server.js";

const config = loadConfigFromEnv();
const server = createAppServer({ config });

server.listen(config.port, "0.0.0.0", () => {
  console.log(
    JSON.stringify({
      level: "info",
      event: "server_started",
      port: config.port,
      rpc_url: config.rpcUrl,
      chain_id: config.chainId,
      realm_path: config.realmPath,
    }),
  );
});

function shutdown(signal: string): void {
  console.log(JSON.stringify({ level: "info", event: "shutdown", signal }));
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
