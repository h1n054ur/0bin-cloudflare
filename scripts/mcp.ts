import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildCreateRequest, encryptPaste, HEADER_LIMITS, MAX_INFLATED_BYTES } from "../src/shared/crypto";
import { CreatePasteBody, CreatePasteResponse, Expiry } from "../src/shared/schemas/paste";

const origin = z.url({ protocol: /^https$/ }).parse(process.env.ZEROBIN_ORIGIN);
const endpoint = new URL("/api/pastes", origin);
const tokenFile = process.env.ZEROBIN_TOKEN_FILE;
if (!tokenFile) throw new Error("Set ZEROBIN_TOKEN_FILE to the create credential path.");
const server = new McpServer({ name: "0bin", version: "1.0.0" });
const failure = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

server.registerTool(
  "create",
  {
    description:
      "Create an encrypted text paste and return the full share link. Anyone with the link can read it. Never include credentials.",
    inputSchema: {
      text: z.string().min(1).max(MAX_INFLATED_BYTES),
      title: z.string().max(HEADER_LIMITS.title).optional(),
      lang: z.string().max(HEADER_LIMITS.lang).optional(),
      expiry: Expiry.default("1d"),
    },
  },
  async ({ text, title, lang, expiry }) => {
    try {
      const token = (await readFile(tokenFile, "utf8")).trim();
      if (!token) return failure("Missing create credential.");
      if (Buffer.byteLength(text) + HEADER_LIMITS.jsonBytes + 4 > MAX_INFLATED_BYTES)
        return failure("Text too large.");
      const paste = await encryptPaste({ kind: "text", body: text, title, lang });
      const body = CreatePasteBody.safeParse(buildCreateRequest(paste, { expiry, burn: false }));
      if (!body.success) return failure("Encrypted paste exceeds the size limit.");
      const res = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "user-agent": "0bin-mcp/1",
        },
        body: JSON.stringify(body.data),
      });
      if (!res.ok) return failure(`Paste creation failed (HTTP ${res.status}).`);
      const { id } = CreatePasteResponse.parse(await res.json());
      return { content: [{ type: "text", text: `${endpoint.origin}/p/${id}#${paste.ikm}` }] };
    } catch {
      return failure("Could not create the paste. Check the credential file and service connection.");
    }
  },
);
await server.connect(new StdioServerTransport());
