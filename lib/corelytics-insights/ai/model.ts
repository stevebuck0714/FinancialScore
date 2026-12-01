/** The model Corelytics Insights uses for planning and explanations. */
export function insightsModel(): string {
  return process.env.OPENAI_MODEL_CUSTOM_REPORTS || process.env.OPENAI_MODEL_ASK || process.env.OPENAI_MODEL || 'gpt-4o';
}
