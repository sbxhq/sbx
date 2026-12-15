import { Button } from "@sbx/ui/components/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Link } from "@tanstack/react-router";

export function NoLongerValid() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>This invitation is no longer valid</CardTitle>
        <CardDescription>
          It expired, was cancelled or was already answered. Ask the person who invited you to send
          a new one.
        </CardDescription>
      </CardHeader>
      <CardFooter>
        <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
          Go home
        </Button>
      </CardFooter>
    </Card>
  );
}
