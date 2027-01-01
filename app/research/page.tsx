import Link from "next/link";
import { redirect } from "next/navigation";
import { currentDiscord } from "@/lib/discord";
import { Button } from "@/components/ui/button";

export default async function ResearchPage() {
  if (!(await currentDiscord())?.reader) redirect("/login");
  return (
    <main className="mx-auto grid max-w-lg gap-5 px-6 py-20">
      <h1 className="font-display text-3xl">Member research is coming soon</h1>
      <p>Your Discord membership is confirmed. You can read the public posts while we prepare this section.</p>
      <Link className="text-primary underline" href="/">Read Labs</Link>
      <form method="post" action="/auth/signout"><Button variant="outline">Sign out</Button></form>
    </main>
  );
}
