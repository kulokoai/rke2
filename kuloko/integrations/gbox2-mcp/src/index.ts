#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";
import { Gbox2Client, loadConfigFromEnv } from "./client.js";

const client = new Gbox2Client(loadConfigFromEnv());

const server = new Server(
  { name: "gbox2-code-rag", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

const sessionTools = [
  {
    name: "gbox2_code_health",
    description:
      "Check the signed-in Kuloko session. Returns the username and clearance. Does not list documents.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "gbox2_code_documents",
    description:
      "List appliance documents this signed-in user is allowed to see. Documents outside their clearance or compartments are omitted, not described. Optional name filter.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive substring of the document name" },
        state: {
          type: "string",
          description: "Status filter: indexed|processing|attention|no-content|no-vectors"
        },
        limit: { type: "number", default: 50 }
      },
      additionalProperties: false
    }
  },
  {
    name: "gbox2_code_search",
    description:
      "Find allowed documents by name. This is the document register, not a content search and not an answer.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Substring to match against document names" },
        top_k: { type: "number", description: "Max documents (1-1000)", default: 20 }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "gbox2_code_ask",
    description:
      "Ask a question over documents this user is allowed to see. The appliance retrieves and answers. Omit chat_model to use that user's default model. A chat_model value must be an exact catalog tag the user is allowed to use.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Question about the allowed documents" },
        top_k: { type: "number", description: "Retrieval depth (1-200)", default: 30 },
        chat_model: {
          type: "string",
          description: "Optional exact installed model tag. Leave empty for the account default."
        }
      },
      required: ["query"],
      additionalProperties: false
    }
  }
];

const legacyTools = [
  {
    name: "gbox2_code_health",
    description: "Check connectivity to the gbox2 RAG API (rag-docs + Qwen pipeline).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "gbox2_code_search",
    description:
      "Vector search the rag-docs index. Returns chunks with source paths and scores (no LLM generation).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language or keyword query" },
        top_k: { type: "number", description: "Max chunks (1-100)", default: 20 }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "gbox2_code_ask",
    description:
      "Full RAG answer using rag-docs retrieval and Qwen 2.5 14B. Returns answer and sources.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Question about the indexed codebase" },
        top_k: { type: "number", description: "Retrieval depth (1-300)", default: 30 }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "gbox2_code_documents",
    description: "List documents in the code ingestion pipeline (state, errors, chunk counts).",
    inputSchema: {
      type: "object",
      properties: {
        state: {
          type: "string",
          description: "Filter: all|landed|queued|extracting|embedding|indexed|failed|rejected"
        },
        limit: { type: "number", default: 50 }
      },
      additionalProperties: false
    }
  }
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: client.usesSession ? sessionTools : legacyTools
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  try {
    let result: unknown;
    const a = (args ?? {}) as Record<string, unknown>;

    switch (name) {
      case "gbox2_code_health":
        result = await client.health();
        break;
      case "gbox2_code_search":
        result = await client.search(String(a.query ?? ""), Number(a.top_k ?? 20));
        break;
      case "gbox2_code_ask":
        result = await client.ask(
          String(a.query ?? ""),
          Number(a.top_k ?? 30),
          a.chat_model != null ? String(a.chat_model) : undefined
        );
        break;
      case "gbox2_code_documents":
        result = await client.listDocuments({
          state: a.state != null ? String(a.state) : undefined,
          limit: Number(a.limit ?? 50),
          query: a.query != null ? String(a.query) : undefined
        });
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [{ type: "text", text: message }]
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
