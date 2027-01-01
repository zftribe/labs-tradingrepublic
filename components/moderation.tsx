"use client";

import { useCallback, useRef, useTransition } from "react";
import { confirmationRequired } from "@/lib/research/types";
import { toast } from "sonner";
import { adminUnpublishPost } from "@/app/admin/actions";

export function useModerationPassword(required: boolean) {
  const dialog = useRef<HTMLDialogElement>(null);
  const resolve = useRef<(password: string | null) => void>(() => {});
  const ask = useCallback(() => {
    if (!required) return Promise.resolve(undefined);
    return new Promise<string | null>(done => {
      resolve.current = done;
      dialog.current!.showModal();
    });
  }, [required]);
  const prompt = required && (
    <dialog ref={dialog} aria-label="Confirm moderation" className="m-auto rounded-lg bg-card p-6 text-foreground backdrop:bg-black/60"
      onClose={event => { event.currentTarget.querySelector("form")?.reset(); resolve.current(null); }}>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        resolve.current(String(new FormData(form).get("password")));
        form.reset();
        dialog.current?.close();
      }}>
        <label>Confirm your Labs password
          <input type="password" autoComplete="current-password" name="password" required
            className="mt-2 block h-12 w-full rounded-lg border px-3" />
        </label>
        <div className="mt-4 flex justify-end gap-3">
          <button type="button" className="min-h-11 px-3" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="min-h-11 rounded-lg bg-primary px-4 text-primary-foreground">Confirm</button>
        </div>
      </form>
    </dialog>
  );
  return { ask, prompt };
}

export function Unpublish({ id, title, required, disabled, className }: {
  id: string; title: string; required: boolean; disabled: boolean; className: string;
}) {
  const { ask, prompt } = useModerationPassword(required);
  const [pending, start] = useTransition();
  return <>
    <button className={className} disabled={disabled || pending} aria-label={"Unpublish " + title}
      onClick={() => start(async () => {
        const form = new FormData();
        form.set("id", id);
        try {
          let error = await adminUnpublishPost(form);
          if (required && error === confirmationRequired) {
            const password = await ask();
            if (!password) return;
            form.set("password", password);
            error = await adminUnpublishPost(form);
          }
          if (error) toast.error(error);
        } catch {
          toast.error("Couldn't unpublish");
        }
      })}>Unpublish</button>
    {prompt}
  </>;
}
