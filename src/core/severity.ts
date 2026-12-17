/**
 * How much a message in the app's own channel matters, shown in front of it as red marks: one for news, two for
 * something to look at soon, three for something stopped that needs a person now.
 */
export type Severity = 1 | 2 | 3

export function severityMark(level: Severity): string {
  return ':red_circle:'.repeat(level) + ':white_circle:'.repeat(3 - level)
}
