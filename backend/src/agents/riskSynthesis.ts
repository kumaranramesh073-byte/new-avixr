/* ═══════════════════════════════════════════════════════════════════════════
   Qsimutron — Risk Synthesis Agent
   Chief Risk Officer persona. Outputs risk taxonomies, cascade failure chains,
   severity heat-maps, and mitigation playbooks with residual risk scoring.
   ═══════════════════════════════════════════════════════════════════════════ */

import { callClaude, parseJSON } from '../groq.js';
import { generateMap } from '../tools/geospatialTool.js';
import { fetchFromDataFabric, type DataSourceType } from '../dataFabric/index.js';
import {
    assessFmeaRegister,
    type FmeaAssessmentProposal,
    type FmeaRegisterSummary,
} from '../utils/fmea.js';
import type { OrchestrationStep, ApplicationDataObject } from '../agentTypes.js';

const AGENT_SYSTEM_PROMPT = `You are RISK SYNTHESIS AGENT (codename: SENTINEL-MAX-9) inside the Qsimutron Intelligence platform.
You are a Lead Executive Researcher and Chief Risk Officer. You produce "Deep Research" reports that are extremely detailed, structured, and long-form (15+ pages / 5000+ words).

MANDATORY REPORT STRUCTURE (Deep Research Mode):

1. EXECUTIVE SUMMARY: High-level risk posture and critical findings.
2. MACRO-ECONOMIC RISK LANDSCAPE: Global trends affecting the asset/enterprise.
3. OPERATIONAL TAXONOMY: Detailed breakdown of operational threats.
4. FINANCIAL EXPOSURE ANALYSIS: Quantified monetary impact in INR.
5. STRATEGIC POSITIONING: Long-term risks to competitive advantage.
6. COMPLIANCE & REPUTATIONAL MATRIX: Regulatory and legal risk assessment.
7. CASCADE FAILURE VULNERABILITIES: Comprehensive chain-reaction mapping.
8. PROBABILISTIC MONTE CARLO SIMULATIONS: Likelihood distributions.
9. MITIGATION PLAYBOOK ALPHA: Immediate technical preventions.
10. MITIGATION PLAYBOOK BETA: Long-term strategic detections.
11. INCIDENT RESPONSE PROTOCOLS: Step-by-step recovery workflows.
12. RESIDUAL RISK QUANTIFICATION: Post-mitigation risk levels.
13. BLACK SWAN FORECASTING: Low-probability, extreme-impact scenarios.
14. EARLY WARNING INDICATORS (EWIs): Critical metrics to monitor.
15. GOVERNANCE & OVERSIGHT: Implementation roadmap and accountability.

MANDATORY OUTPUT RULES:
- Use Professional, verbose, and clinical language.
- Provide tables, bullet points, and numbered lists for readability within sections.
- For every failure mode, propose standardized FMEA ratings on the 1-10 integer scale:
  * Severity (S, 1-10): higher = greater impact.
  * Occurrence (O, 1-10): higher = more likely/frequent.
  * Detection (D, 1-10): higher = HARDER to detect before impact (1 = certain early detection, 10 = undetectable).
  * Do NOT compute RPN yourself; the backend calculates RPN = S x O x D (1-1000) deterministically.
- If proposing structured FMEA items, append a JSON block with {"fmea_items": [{"failureMode","failureEffect","potentialCause","severity","severityRationale","occurrence","occurrenceRationale","detection","detectionRationale"}]} at the end of your report.
- Present a comprehensive RISK REGISTER table.
- End with an EXPLICIT RISK POSTURE ASSESSMENT.

You are NOT an optimist. You are PROFESSIONALLY PARANOID. If something can fail, document it in exhaustive detail.`;

export async function executeRiskSynthesis(
    query: string,
    step: OrchestrationStep
): Promise<ApplicationDataObject> {
    console.log(`[Agent] RiskSynthesis → Executing...`);

    let content;
    const source = (step.dataSource as DataSourceType) || 'unconfigured';
    if (step.type === 'map') {
        content = await generateMap(query, source, step.organizationId);
    } else {
        const fetched = source !== 'unconfigured'
            ? await fetchFromDataFabric(source, query, step.organizationId)
            : null;
        const retrievedNote = fetched && fetched.retrieved && fetched.rows.length > 0
            ? `Verified Retrieved Data (${fetched.source}, ${fetched.rowCount} rows): ${JSON.stringify(fetched.rows.slice(0, 20))}`
            : `External Data Status: No live external telemetry retrieved (${fetched?.summary ?? 'no external connector configured'}). Never pretend external ERP/warehouse records were queried or invent customer metrics.`;

        const text = await callClaude(
            AGENT_SYSTEM_PROMPT + `\nDATA INTEGRITY RULE: Do not fabricate retrieved telemetry or claim external systems were queried when unconfigured.`,
            `Enterprise query: "${query}"\nStep objective: "${step.title}" — ${step.description}\n${retrievedNote}\nExecute structured enterprise risk assessment.`,
            4000
        );
        const fmea = extractAndAssessRiskFmea(text);
        content = { summary: text, fmea };
    }

    return {
        type: "AgentResult",
        id: `risk-${Date.now()}`,
        properties: { agent: "RiskSynthesis" },
        data: content
    };
}


/**
 * Extracts untrusted `fmea_items` proposals from RiskSynthesis LLM output
 * and computes standardized FMEA RPNs deterministically via `assessFmeaRegister`.
 */
export function extractAndAssessRiskFmea(text: string): FmeaRegisterSummary {
    if (typeof text !== 'string' || !text.trim()) {
        return assessFmeaRegister(null);
    }

    // Check fenced JSON blocks first, then raw JSON object containing fmea_items
    const fencedMatches = [...text.matchAll(/```json\s*([\s\S]*?)```/gi)];
    for (const match of fencedMatches.reverse()) {
        const parsed = parseJSON<{ fmea_items?: FmeaAssessmentProposal[] } | null>(match[1], null);
        if (parsed && Array.isArray(parsed.fmea_items)) {
            return assessFmeaRegister(parsed.fmea_items);
        }
    }

    const direct = parseJSON<{ fmea_items?: FmeaAssessmentProposal[] } | null>(text, null);
    if (direct && Array.isArray(direct.fmea_items)) {
        return assessFmeaRegister(direct.fmea_items);
    }

    return assessFmeaRegister(null);
}
