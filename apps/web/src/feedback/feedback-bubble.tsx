import { FeedbackNote } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { Popover, PopoverContent, PopoverTrigger } from "@sbx/ui/components/popover";
import { Text } from "@sbx/ui/components/text";
import { Textarea } from "@sbx/ui/components/textarea";
import { sessionReplayUrl } from "@sbx/ui/lib/analytics";
import { cn } from "@sbx/ui/lib/utils";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { CircleCheckIcon, MessageSquareIcon } from "lucide-react";
import { useRef, useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { submitForm } from "../shared/submit-form.ts";
import { recentErrors } from "./recent-errors.ts";

const FeedbackValues = Schema.Struct({ note: FeedbackNote });

/* ─────────────────────────────────────────────────────────
 * ANIMATION STORYBOARD: sending a note
 *
 * Read top-to-bottom. Each value is ms after Send. The thanks shows at once (the send is
 * optimistic); a failed send brings the form back with the note still in it. Timings follow
 * Emil Kowalski's rules: a product UI group finishes in about 300ms, exits are shorter than
 * entrances, and only the small check gets a spring's bounce (`ease-spring`), so it reads as alive.
 *
 *    0ms   the form fades out, scale 1 → 0.97 (150ms)
 *   40ms   the check fades in, scale 0.9 → 1 on a light spring (300ms)
 *   90ms   the thanks line fades in, 4px up (220ms)
 * 2000ms   once the note is sent, the panel closes into the bubble
 * ───────────────────────────────────────────────────────── */

const TIMING = {
  checkIn: 40, // the check appears, while the form is still leaving
  thanksIn: 90, // the thanks line follows the check
  close: 2000, // earliest the panel closes, if the send has finished
};

type Stage = 0 | 1 | 2 | 3;

export function FeedbackBubble() {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<Stage>(0);
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const sentAt = useRef(0);
  const bubble = useRef<HTMLButtonElement>(null);
  const clearTimers = () => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current = [];
  };
  const sendFeedback = useMutation({
    mutationFn: async ({ note }: typeof FeedbackValues.Type) => {
      // What sbx's team needs to find what the person saw, read as the note is sent.
      const fields: Record<string, string> = {
        source: "web",
        page: window.location.href.slice(0, 2000),
        browser: navigator.userAgent.slice(0, 2000),
        viewport: `${window.innerWidth}x${window.innerHeight} at ${window.devicePixelRatio}x`,
        language: navigator.language,
        "time-zone": Intl.DateTimeFormat().resolvedOptions().timeZone,
        theme: "light",
      };
      if (document.documentElement.classList.contains("dark")) fields.theme = "dark";
      const errors = recentErrors();
      if (errors !== "") fields.errors = errors.slice(-2000);
      const replay = await sessionReplayUrl();
      if (replay !== undefined) fields.replay = replay;
      return runApi((client) => client.feedback.sendFeedback({ payload: { note, fields } }));
    },
    onSuccess: () => {
      // Closed before the send finished: a reopened panel stays open, and starts empty.
      if (sentAt.current === 0) return;
      const wait = Math.max(0, TIMING.close - (performance.now() - sentAt.current));
      timers.current.push(setTimeout(() => setOpen(false), wait));
    },
    onError: () => {
      clearTimers();
      setStage(0);
      // Closed on the thanks before the send failed: open again with the note and why.
      if (sentAt.current === 0) setOpen(true);
    },
  });
  const form = useForm({
    defaultValues: { note: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(FeedbackValues) },
    onSubmit: ({ value }) => {
      clearTimers();
      sentAt.current = performance.now();
      setStage(1);
      timers.current.push(setTimeout(() => setStage(2), TIMING.checkIn));
      timers.current.push(setTimeout(() => setStage(3), TIMING.thanksIn));
      sendFeedback.mutate(value);
    },
  });

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen && sendFeedback.isSuccess) {
          form.reset();
          sendFeedback.reset();
        }
        setOpen(nextOpen);
      }}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        clearTimers();
        sentAt.current = 0;
        setStage(0);
        // The note stays until it is through; a send still on its way finishes on its own.
        if (sendFeedback.isPending) return;
        if (sendFeedback.isSuccess) form.reset();
        sendFeedback.reset();
      }}
    >
      <PopoverTrigger
        render={
          <Button
            ref={bubble}
            size="bubble"
            aria-label="Send feedback"
            className="fixed right-4 bottom-4 z-40"
          />
        }
      >
        <MessageSquareIcon />
      </PopoverTrigger>
      <PopoverContent growFromCorner={bubble} size="lg">
        {/* Both stay mounted in one grid cell: the panel keeps its size and nothing mounts mid-motion. */}
        <div className="grid">
          <div
            aria-hidden={stage < 2}
            className="col-start-1 row-start-1 flex flex-col items-center justify-center gap-3"
          >
            <CircleCheckIcon
              className={cn(
                "size-8 text-primary transition duration-300 ease-spring motion-reduce:scale-100",
                stage < 2 && "scale-90 opacity-0",
              )}
            />
            <div
              className={cn(
                "transition duration-220 ease-out motion-reduce:translate-y-0",
                stage < 3 && "translate-y-1 opacity-0",
              )}
            >
              <Text variant="title" size="sm">
                Thanks, sbx&apos;s team will reply by email
              </Text>
            </div>
          </div>
          <p role="status" className="sr-only">
            {stage >= 2 && "Thanks, sbx's team will reply by email"}
          </p>
          <form
            inert={stage > 0}
            aria-hidden={stage > 0}
            noValidate
            onSubmit={submitForm(form)}
            className={cn(
              "col-start-1 row-start-1 transition duration-150 ease-out motion-reduce:scale-100",
              stage > 0 && "scale-97 opacity-0",
            )}
          >
            <FieldGroup>
              <form.Field name="note">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor={field.name}>Send feedback</FieldLabel>
                    <Textarea
                      id={field.name}
                      name={field.name}
                      className="min-h-32"
                      autoFocus
                      placeholder="A bug, something confusing, something missing…"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                          event.preventDefault();
                          void form.handleSubmit();
                        }
                      }}
                      aria-invalid={!field.state.meta.isValid}
                    />
                    <FieldError errors={field.state.meta.errors} />
                  </Field>
                )}
              </form.Field>
              {sendFeedback.isError && (
                <Alert variant="destructive">
                  <AlertTitle>Couldn't send your feedback</AlertTitle>
                  <AlertDescription>{errorMessage(sendFeedback.error)}</AlertDescription>
                </Alert>
              )}
              <div className="flex justify-end">
                <Button type="submit">Send</Button>
              </div>
            </FieldGroup>
          </form>
        </div>
      </PopoverContent>
    </Popover>
  );
}
