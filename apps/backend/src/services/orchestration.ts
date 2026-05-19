import type { LayerStatus } from "@labz/contracts";

/**
 * Agent / orchestration layer scaffolding.
 *
 * The runtime's Orchestration agent (docs/agents/orchestration.md) is
 * the authoritative workflow runner. The backend never owns multi-
 * step workflow state; it translates client intents into workflow
 * requests and returns approval handles for any medium/high-risk
 * action.
 *
 * Foundation slice: no workflows are registered or dispatched. This
 * file declares the seam future agents will plug into.
 *
 * FUTURE: each runtime agent (Identity, Memory, Task Execution,
 * Monitoring, Orchestration) registers as a `WazAgent` and the
 * orchestrator dispatches per the workflow representation chosen
 * by a future ADR.
 */

export interface WazAgent {
  /** Stable, kebab-case id, e.g. "identity-permissioning-security". */
  id: string;
  /** One-line description shown in operator views. */
  description: string;
}

export interface OrchestrationService {
  registerAgent(agent: WazAgent): void;
  listAgents(): WazAgent[];
  /** Reports the orchestration seam for /api/status. */
  describe(): LayerStatus;
}

export class StubOrchestrationService implements OrchestrationService {
  private readonly agents = new Map<string, WazAgent>();

  registerAgent(agent: WazAgent): void {
    this.agents.set(agent.id, agent);
  }

  listAgents(): WazAgent[] {
    return [...this.agents.values()];
  }

  describe(): LayerStatus {
    const count = this.agents.size;
    return {
      name: "orchestration",
      status: "stub",
      notes:
        count === 0
          ? "Workflow / approval-pipeline adapter. No runtime agents registered. " +
            "Foundation slice dispatches no workflows."
          : `Workflow / approval-pipeline adapter. ${count} agent(s) registered.`,
    };
  }
}

/**
 * Bootstraps a fresh orchestrator with the 5 runtime agents listed
 * as "known but unimplemented" so /api/status reflects the spec
 * roster honestly.
 */
export function buildOrchestration(): OrchestrationService {
  const o = new StubOrchestrationService();
  // These ids mirror docs/agents/. None of them are implemented yet.
  o.registerAgent({
    id: "identity-permissioning-security",
    description: "Authn, authz, scoped permissions, credential safety, audit, anomaly detection.",
  });
  o.registerAgent({
    id: "personal-context-memory",
    description: "Cross-source ingestion, entity resolution, durable memory layers.",
  });
  o.registerAgent({
    id: "task-execution",
    description: "Concrete external actions with risk classification and reversibility metadata.",
  });
  o.registerAgent({
    id: "monitoring-alerting-escalation",
    description: "Proactive alerts, urgency classification, briefings, quiet hours.",
  });
  o.registerAgent({
    id: "orchestration",
    description: "Planning, routing, multi-step workflows, approval-gate enforcement.",
  });
  return o;
}
