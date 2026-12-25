// Node's HTTP server in front of the handler. It passes on the method, the URL and the body, and nothing else about
// the request. It writes no log.
import { createServer as nodeServer } from "node:http";
import collector from "./index.js";

export function createServer(env, { requestMs = 10_000, headerMs = 5_000, checkMs = 1_000 } = {}) {
  const limits = { requestTimeout: requestMs, headersTimeout: headerMs, connectionsCheckingInterval: checkMs };
  return nodeServer(limits, async (req, res) => {
    try {
      // destroyOnReturn: false, so that giving up on a long body leaves the connection open for the 413
      const body = ReadableStream.from(req.iterator({ destroyOnReturn: false }));
      const url = "http://collector" + (req.url.startsWith("/") ? req.url : "/");
      const { status } = await collector.fetch({ method: req.method, url, body }, env);
      res.writeHead(status, req.complete ? {} : { connection: "close" });
      res.end();
      req.resume();   // drop what the handler did not read
    } catch {
      res.destroy();   // the client left, or was too slow: nothing to answer and nothing to record
    }
  });
}
