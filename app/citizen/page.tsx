import Link from "next/link";
export default function CitizenPage() {
  return (
    <main className="mx-auto grid max-w-lg gap-5 px-6 py-20">
      <h1 className="font-display text-3xl">Become a Citizen</h1>
      <p>Member research is for Citizens and Eternals. Join the Trading Republic Discord and ask the team how to become a Citizen. Once you have the role, sign in again.</p>
      <a className="text-primary underline" href="https://discord.gg/SXEEhgmeTn">Join Trading Republic on Discord</a>
      <Link href="/login">Back to sign in</Link>
    </main>
  );
}
