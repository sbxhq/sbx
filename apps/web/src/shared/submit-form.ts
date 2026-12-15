import type * as React from "react";

export const submitForm =
  (form: { handleSubmit: () => Promise<void> }) => (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.handleSubmit();
  };
