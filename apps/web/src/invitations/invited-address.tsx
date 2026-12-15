import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@sbx/ui/components/item";
import { MailIcon } from "lucide-react";

export function InvitedAddress({ email }: { email: string }) {
  return (
    <Item variant="muted" size="sm">
      <ItemMedia variant="icon">
        <MailIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{email}</ItemTitle>
        <ItemDescription>The invitation was sent to this address.</ItemDescription>
      </ItemContent>
      <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
    </Item>
  );
}
