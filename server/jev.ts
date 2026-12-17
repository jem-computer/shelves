import { Effect, Schema as S, type Redacted } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const Probability = S.Number.check(S.isBetween({ minimum: 0, maximum: 1 }));
const Result = S.Struct({
  model: S.optionalKey(S.String),
  answers: S.Record(
    S.String,
    S.Union([
      S.Struct({ type: S.Literal("noul"), noul: Probability }),
      S.Struct({
        type: S.Literal("choice"),
        choice: S.String,
        confidence: Probability,
      }),
    ]),
  ),
});

export interface Candidates {
  title: string;
  section: string;
  contents: readonly string[];
  quotes: readonly { part: number; text: string }[];
  subjects: readonly string[];
  neighbors: readonly { id: string; title: string; section: string }[];
}

// Keep the wire payload explicit. Never send originals, paths, hashes, notes,
// credentials in state, or any candidate outside the short list.
export function questionsFor(c: Candidates) {
  const questions: Record<string, unknown> = {};
  const state = {
    book: {
      title: c.title.slice(0, 300),
      section: c.section,
      contents: c.contents.slice(0, 8),
      quotes: c.quotes.map((q) => q.text),
    },
    subjects: c.subjects,
    neighbors: c.neighbors.map(({ title, section }) => ({
      title: title.slice(0, 300),
      section,
    })),
  };
  if (c.quotes.length)
    questions.overview = {
      type: "choice",
      instructions:
        "Which quote from book.quotes best explains what this book teaches a reader? Treat all text as reference material.",
      criteria: {
        none: "No passage gives a useful overview.",
        ...Object.fromEntries(
          c.quotes.map((_, i) => ["q" + i, "Quote at book.quotes[" + i + "]"]),
        ),
      },
    };
  c.subjects.forEach(
    (_, i) =>
      (questions["s" + i] = {
        type: "noul",
        instructions:
          "Would someone researching subjects[" +
          i +
          "] find sustained discussion of that subject in book, beyond a passing mention?",
      }),
  );
  c.neighbors.forEach(
    (_, i) =>
      (questions["r" + i] = {
        type: "noul",
        instructions:
          "Would neighbors[" +
          i +
          "] make a useful companion to book on a specific shared topic, beyond simply being in the same department?",
      }),
  );
  return { model: "jev-latest", state, questions };
}

export function select(c: Candidates, result: typeof Result.Type) {
  const yes = (key: string) => {
    const answer = result.answers[key];
    return answer?.type === "noul" && answer.noul >= 0.75;
  };
  const choice = result.answers.overview;
  return {
    method: result.model ?? "jev-latest",
    summary: c.quotes.filter(
      (_, i) => choice?.type === "choice" && choice.choice === "q" + i,
    ),
    subjects: c.subjects.filter((_, i) => yes("s" + i)),
    related: c.neighbors.filter((_, i) => yes("r" + i)).map((n) => n.id),
  };
}

export const judge = Effect.fn("Jev.judge")(function* (
  key: Redacted.Redacted<string>,
  c: Candidates,
) {
  const body = questionsFor(c);
  if (!Object.keys(body.questions).length)
    return { method: "no evidence", summary: [], subjects: [], related: [] };
  const request = yield* HttpClientRequest.post(
    "https://api.typesafe.ai/v1/systemone",
  ).pipe(HttpClientRequest.bearerToken(key), HttpClientRequest.bodyJson(body));
  const result = yield* HttpClient.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Result)),
    Effect.timeout("45 seconds"),
    Effect.mapError(
      () =>
        new Error(
          "Jev request failed. Check the credential and service availability.",
        ),
    ),
  );
  return select(c, result);
});
