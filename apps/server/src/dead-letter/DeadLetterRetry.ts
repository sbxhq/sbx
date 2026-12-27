import { DeadLetterId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

/** One retry a person asked for, keyed by dead letter and attempt so asking twice runs one. */
export const DeadLetterRetry = Schema.Struct({ deadLetterId: DeadLetterId, attempt: Schema.Int });

export const DeadLetterRetryJob = OutboxJob("DeadLetterRetry", DeadLetterRetry);
