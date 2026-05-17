import type { AppConfig } from "../config.js";
import type { OpenAiProvider } from "../providers/openai.js";
import type { AuditLog } from "../services/audit.js";
import { ChatRouterService } from "../services/chat-router/index.js";
import { FoundationChatService, type ChatService } from "../services/chat.js";
import { GmailDraftSuggestService } from "../services/gmail-draft.js";
import type { GoogleService } from "../services/google/index.js";
import type { ConversationService } from "../services/memory/conversation.js";
import type { PersonalContextBootstrapService } from "../services/memory/context-bootstrap.js";
import type { MemoryExtractionService } from "../services/memory/extraction.js";
import type { MemoryStoreService } from "../services/memory/store.js";
import type { SessionSummarizerService } from "../services/memory/summarizer.js";
import { PeopleMemoryService } from "../services/people/index.js";
import type { PersonalContextService } from "../services/personal-context.js";

export interface BuiltChat {
  chatRouter: ChatRouterService;
  peopleMemory: PeopleMemoryService;
  chat: ChatService;
  gmailDraftSuggest: GmailDraftSuggestService;
}

export function buildChat(args: {
  config: AppConfig;
  llm: OpenAiProvider;
  audit: AuditLog;
  google: GoogleService;
  memoryStore: MemoryStoreService;
  personalContext: PersonalContextService;
  conversation: ConversationService;
  memoryExtraction: MemoryExtractionService;
  sessionSummarizer: SessionSummarizerService;
  contextBootstrap: PersonalContextBootstrapService;
}): BuiltChat {
  const {
    config,
    llm,
    audit,
    google,
    memoryStore,
    personalContext,
    conversation,
    memoryExtraction,
    sessionSummarizer,
    contextBootstrap,
  } = args;
  const chatRouter = new ChatRouterService({
    config,
    provider: llm,
    audit,
    google,
    memoryStore,
  });
  const peopleMemory = new PeopleMemoryService({ audit });
  const chat = new FoundationChatService({
    config,
    provider: llm,
    audit,
    personalContext,
    conversation,
    memoryStore,
    memoryExtraction,
    sessionSummarizer,
    contextBootstrap,
    chatRouter,
    peopleMemory,
  });
  // ADR-0011: second authorised LlmProvider consumer. The seam used here
  // is the same `LlmProvider` interface — no new SDK import.
  const gmailDraftSuggest = new GmailDraftSuggestService({
    config,
    provider: llm,
    oauth: google.getOAuthClient(),
    gmail: google.getGmailClient(),
    audit,
    personalContext,
  });
  return { chatRouter, peopleMemory, chat, gmailDraftSuggest };
}
