"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ModulePicto } from "@/components/module-icon";
import { Button, Card, PageHeader } from "@/components/ui";
import { useApp } from "@/lib/store";
import type { ModuleInfo } from "@/lib/types";
import { api, cn } from "@/lib/utils";

const STATUS: Record<ModuleInfo["status"], { label: string; className: string }> = {
  core: { label: "Actif", className: "bg-accent-soft text-accent" },
  linked: { label: "Branché", className: "border border-ink text-ink" },
  soon: { label: "Bientôt", className: "bg-ink/[0.06] text-ink-3" },
};

export default function ModulesPage() {
  const { me, modules, integrations } = useApp();
  return (
    <>
      <PageHeader title="Suite" subtitle="TickUp est le module de gestion de projet de la suite. Cordée en est la base." />
      <div className="scroll-thin flex-1 overflow-y-auto p-7 max-md:p-4">
        <div className="mx-auto grid max-w-[860px] gap-3 sm:grid-cols-2">
          {modules.map((m, i) => {
            const status = STATUS[m.status];
            const inner = (
              <Card className={cn("rise flex h-full flex-col gap-3", (m.href || m.url) && "press hover:bg-surface-2")} style={{ animationDelay: `${i * 40}ms` }}>
                <div className="flex items-center gap-3">
                  <ModulePicto icon={m.icon} className={cn("size-10", m.status === "soon" && "opacity-45 grayscale")} />
                  <div className="min-w-0 flex-1">
                    <h2 className="text-[15px] font-medium leading-tight">{m.name}</h2>
                    <p className="text-[12.5px] leading-tight text-ink-3">{m.role}</p>
                  </div>
                  <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", status.className)}>{status.label}</span>
                </div>
                <p className="text-[13px] text-ink-2">{m.description}</p>
                {m.url && (
                  <span className="mt-auto flex items-center gap-1 text-[12.5px] font-medium text-accent">
                    Ouvrir {m.name}
                    <ArrowUpRight className="size-3.5" />
                  </span>
                )}
              </Card>
            );
            return m.url ? (
              <a key={m.id} href={m.url} target="_blank" rel="noreferrer">
                {inner}
              </a>
            ) : m.href ? (
              <Link key={m.id} href={m.href}>
                {inner}
              </Link>
            ) : (
              <div key={m.id}>{inner}</div>
            );
          })}
        </div>
        <p className="mx-auto mt-5 max-w-[860px] text-[12.5px] text-ink-3">
          Pour brancher un outil, indique son adresse dans le fichier .env (CORDEE_URL, CAIRN_URL, METRICOVE_URL, ALFRED_URL, NINO_URL). Il apparaît alors ici et dans la barre de gauche.
        </p>
        <Card className="mx-auto mt-5 flex max-w-[860px] flex-col gap-3">
          <h2 className="text-[15px] font-medium">Échanges avec la suite</h2>
          <Line on={integrations.compte} title="Compte Postmelo" text="On entre dans TickUp avec son Compte Postmelo, le même pour tous les outils. Le mot de passe TickUp reste en secours." off="Définis COMPTE_URL, COMPTE_CLIENT_SECRET (32 caractères au moins) et APP_URL dans .env pour l'activer." />
          <Line on={integrations.apiToken} title="API entrante" text="Les autres outils (Cordée, Hermes, Claude Code, un script) créent et lisent des tickets avec « Authorization: Bearer API_TOKEN »." off="Définis API_TOKEN (24 caractères au moins) dans .env pour l'ouvrir." />
          <Line
            on={integrations.webhook}
            title="Événements sortants"
            text="Chaque ticket créé, modifié, commenté ou supprimé est envoyé en JSON à SUITE_WEBHOOK_URL. Branché sur Lamio, chaque projet y a son canal."
            off="Définis SUITE_WEBHOOK_URL dans .env pour prévenir un autre outil à chaque changement (Lamio : un canal par projet)."
          >
            {integrations.webhook && me.role === "admin" && <SyncButton />}
          </Line>
          <Line
            on={integrations.github}
            title="GitHub"
            text="Une PR, une branche ou un commit qui nomme un ticket (WEB-12) s'y rattache. Ouvrir la PR passe le ticket en cours, la fusionner le termine. Dans chaque dépôt : Settings, Webhooks, adresse /api/github/webhook de TickUp, type application/json, le secret, événements « Pull requests » et « Pushes »."
            off="Définis GITHUB_WEBHOOK_SECRET (16 caractères au moins) dans .env, puis ajoute le webhook dans tes dépôts GitHub."
          />
          <p className="text-[12px] text-ink-3">
            La description de l&apos;API est publique sur <code className="font-mono">/api/suite</code>, le détail est dans le README.
          </p>
        </Card>
      </div>
    </>
  );
}

function Line({ on, title, text, off, children }: { on: boolean; title: string; text: string; off: string; children?: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", on ? "bg-ink" : "border border-ink-3")} />
      <div>
        <p className="text-[13.5px] font-medium">
          {title} <span className="font-normal text-ink-3">· {on ? "active" : "inactive"}</span>
        </p>
        <p className="text-[12.5px] text-ink-3">{on ? text : off}</p>
        {children}
      </div>
    </div>
  );
}

/** Sends every project to SUITE_WEBHOOK_URL: the other tool catches up (Lamio creates the missing channels), and we see if it answers. */
function SyncButton() {
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api<{ message: string | null }>("/api/suite/sync", { method: "POST" });
      toast.success("Projets envoyés", { description: r.message ?? "L'outil d'en face a bien reçu la liste." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" className="mt-2" onClick={sync} disabled={busy}>
      <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
      Synchroniser les projets
    </Button>
  );
}
