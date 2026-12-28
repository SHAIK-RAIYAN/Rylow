import { AsksFirst } from "@/components/home/asks-first";
import { ModelsSection } from "@/components/home/models";
import { MoreSection } from "@/components/home/more";
import { OpenSourceSection } from "@/components/home/open-source";
import { ProductShot } from "@/components/home/product-shot";
import { ThemesSection } from "@/components/home/themes";
import { VoiceSection } from "@/components/home/voice";
import { InstallBox } from "@/components/install/install-box";
import { Page } from "@/components/motion/page";

export default function Home() {
  return (
    <Page className="container-page pt-24 pb-40">
      <h1 className="text-display font-semibold tracking-[-0.035em]">Tell your terminal what to build.</h1>
      <p className="mt-6 max-w-xl text-lead text-ink-2">
        Rylow is an open-source coding agent. It reads your code, <span className="text-ink">makes the change</span>{" "}
        and <span className="text-ink">asks before anything risky</span>.
      </p>
      <div className="mt-10">
        <InstallBox />
      </div>
      <div className="mt-20">
        <ProductShot />
      </div>
      <ModelsSection />
      <AsksFirst />
      <VoiceSection />
      <ThemesSection />
      <MoreSection />
      <OpenSourceSection />
    </Page>
  );
}
