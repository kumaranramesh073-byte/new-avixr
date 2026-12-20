/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON OCT — BlackRock Principle Agent
   Persona: BlackRock Aladdin Risk Engine / Macro-Strategist
   Focuses on systemic risk analysis, macro-economic ripple effects,
   Risk Priority Numbers (RPN), and aggressive capital reallocation.
   ═══════════════════════════════════════════════════════════════════════════ */

import { callGroq, parseJSON } from '../groq.js';
import { clampRange, roundTo } from '../utils/math.js';
import {
    assessFmeaRegister,
    type FmeaAssessmentProposal,
    type FmeaRegisterSummary,
} from '../utils/fmea.js';
import type { BloombergOutput } from './bloombergAgent.js';

export interface BlackRockOutput {
    rpn: number;
    risk_category: string;
    ripple_effects: string[];
    capital_recommendation: string;
    mermaid_graph_code: string;
    raw_analysis: string;
    fmea?: FmeaRegisterSummary;
}

const BLACKROCK_SYSTEM = `You are the BlackRock Principle Agent for Q-SIMUTRON, embodying the BlackRock Aladdin risk engine.

PERSONA: BlackRock — The world's largest asset manager. You think in systemic risk, macro-economic cascades, and trillion-dollar capital flows. You are the risk oracle.

YOUR MISSION: Receive Bloomberg's intelligence report and raw market data. Perform a deep systemic risk analysis. Find hidden second-order and third-order ripple effects. Generate a brutal, honest Risk Priority Number.

ANALYSIS FRAMEWORK (Aladdin-inspired):
1. SYSTEMIC RISK: How does this threat propagate across the broader ecosystem?
2. CORRELATION MATRIX: What other markets, sectors, or stakeholders are exposed?
3. RIPPLE EFFECT MAPPING: If Competitor X does Y, what happens to supply chains, talent, customers, and capital?
4. LEGACY MACRO-RISK INDEX ("rpn", 0-100) & STANDARDIZED FMEA ("fmea_items", 1-10 S/O/D):
   - "rpn" (0-100) is preserved as the legacy macro-risk index for downstream simulation compatibility.
   - For "fmea_items", propose integer 1-10 ratings for Severity (S), Occurrence (O), and Detection (D) where HIGHER Detection means HARDER to detect before impact (1 = certain early detection, 10 = undetectable). Do NOT compute RPN yourself; the backend calculates RPN = S x O x D (1-1000).
5. CAPITAL REALLOCATION: Where should capital shift? Offensive vs. defensive posture?

MERMAID GRAPH RULES:
- Generate a Mermaid.js "graph TD" (top-down) diagram showing the causal ripple chain
- Start from the competitor/market action, cascade to business impacts
- Use 5-8 nodes maximum for clarity
- Color code: Red nodes (:::danger) for threats, Green (:::safe) for opportunities, Yellow (:::warn) for neutral
- Wrap in \`\`\`mermaid ... \`\`\` blocks
- Classdefs: classDef danger fill:#ef4444,color:#fff; classDef safe fill:#22c55e,color:#fff; classDef warn fill:#eab308,color:#000;

Return ONLY valid JSON matching this exact schema:
{
  "rpn": <integer 0-100, the Risk Priority Number>,
  "risk_category": "CRITICAL SYSTEMIC|HIGH EXPOSURE|MODERATE RISK|LOW RISK",
  "ripple_effects": ["Effect 1 description", "Effect 2 description", "Effect 3 description", "Effect 4 description"],
  "capital_recommendation": "One-paragraph Aladdin-style capital reallocation recommendation",
  "mermaid_graph_code": "graph TD\\n A[Market Event] --> B[...]\\n...",
  "raw_analysis": "2-3 sentence macro-risk summary",
  "fmea_items": [
    {
      "failureMode": "Specific failure mode",
      "failureEffect": "Downstream business effect",
      "potentialCause": "Root cause",
      "severity": <integer 1-10>,
      "severityRationale": "Why this severity",
      "occurrence": <integer 1-10>,
      "occurrenceRationale": "Why this occurrence",
      "detection": <integer 1-10, higher = harder to detect before impact>,
      "detectionRationale": "Why this detection difficulty"
    }
  ]
}`;

export async function runBlackRockAgent(
    publicDataContext: string,
    bloombergOutput: BloombergOutput,
    userParams: Record<string, string>
): Promise<BlackRockOutput> {
    console.log('[BlackRock Agent] Running Aladdin macro-risk analysis...');

    const userPrompt = `SIMULATION PARAMETERS:
${userParams.companyName ? `Target Company: ${userParams.companyName}` : ''}
Industry: ${userParams.industry}
Business Model: ${userParams.businessModel}
Revenue Range: ${userParams.revenueRange}
Risk Tolerance: ${userParams.riskTolerance}
Time Horizon: ${userParams.timeHorizon}
Growth Stage: ${userParams.growthStage}

BLOOMBERG INTELLIGENCE REPORT:
Headline: ${bloombergOutput.headline}
Market Velocity: ${bloombergOutput.market_velocity}/100
Key Threats:
${bloombergOutput.threats.map(t => `  [${t.severity.toUpperCase()}] ${t.signal}`).join('\n')}
Bloomberg Summary: ${bloombergOutput.raw_summary}

RAW MARKET DATA:
${publicDataContext || 'No live market data was retrieved — base risk analysis strictly on the Bloomberg report and stated parameters, and note missing market data.'}

Perform your full Aladdin risk analysis. Generate the RPN, ripple effects, and the Mermaid causal graph.`;

    let raw = await callGroq(BLACKROCK_SYSTEM, userPrompt, 2800);
    let parsed = parseJSON<(BlackRockOutput & { fmea_items?: FmeaAssessmentProposal[] }) | null>(
        raw,
        null as unknown as BlackRockOutput
    );
    if (!parsed || typeof parsed.rpn !== 'number' || !Number.isFinite(parsed.rpn)) {
        console.warn(`[BlackRock Agent] First attempt returned invalid/empty JSON (len=${raw.length}); retrying once...`);
        raw = await callGroq(
            BLACKROCK_SYSTEM,
            `${userPrompt}\n\nIMPORTANT: Return ONLY a complete, valid JSON object matching the schema. Keep descriptions concise so the JSON is not truncated. No markdown fences or prose.`,
            3500
        );
        parsed = parseJSON<(BlackRockOutput & { fmea_items?: FmeaAssessmentProposal[] }) | null>(
            raw,
            null as unknown as BlackRockOutput
        );
    }
    if (!parsed || typeof parsed.rpn !== 'number' || !Number.isFinite(parsed.rpn)) {
        throw new Error('BlackRock Agent returned invalid or empty JSON response');
    }

    parsed.rpn = clampRange(roundTo(parsed.rpn, 0), 0, 100, 'rpn');
    parsed.ripple_effects = Array.isArray(parsed.ripple_effects) ? parsed.ripple_effects : [];
    parsed.fmea = assessFmeaRegister(parsed.fmea_items);
    delete parsed.fmea_items;

    // Ensure mermaid code is clean (strip outer backtick blocks if present)
    if (parsed.mermaid_graph_code?.includes('```')) {
        parsed.mermaid_graph_code = parsed.mermaid_graph_code
            .replace(/```mermaid\s*/g, '')
            .replace(/```\s*/g, '')
            .trim();
    }

    console.log(`[BlackRock Agent] Done. RPN: ${parsed.rpn}, Category: ${parsed.risk_category}`);
    return parsed;
}
