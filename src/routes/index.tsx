import { createFileRoute } from "@tanstack/react-router";
import { DrumMachine } from "@/components/DrumMachine";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "GM Drum Machine – Step sequencer HTML5" },
      { name: "description", content: "Drum machine General MIDI nel browser: import/export .mid, metro e BPM variabili, count-in e loop." },
      { property: "og:title", content: "GM Drum Machine" },
      { property: "og:description", content: "Step sequencer General MIDI con import/export .mid e count-in." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: DrumMachine,
});
