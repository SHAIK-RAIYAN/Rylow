// TEMPORARY design lab (removed before shipping).
import { Landscape } from "@/components/landscape/landscape";

export default function Lab() {
  return (
    <main className="space-y-8 p-8">
      <div className="aspect-[16/9] w-full overflow-hidden rounded-2xl">
        <Landscape />
      </div>
      <div className="h-64 w-full overflow-hidden rounded-2xl">
        <Landscape variant="footer" />
      </div>
    </main>
  );
}
