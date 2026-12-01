"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";

// --- LIB IMPORTS ---
import { extractDemographics, isValidSex } from "./lib/extraction";
import { ageFromBirthDate } from "./lib/birthDate";
import { checkClinicalRules } from "./lib/clinicalRules";
import {
  getAuditStats,
  exportAuditLog,
  logRuleViolation,
} from "./lib/audit";

// --- TYPE IMPORTS ---
import type {
  ClinicalData,
  ClinicalOutputs,
  ChatMessage,
  EngineStatus,
  Settings,
  PatientRecord,
  PatientProfile,
  Consulta,
  ConsultaEntry,
  ToastState,
} from "./types/clinical";
import { DEFAULT_SETTINGS } from "./types/clinical";
import { createBlankPatient } from "./utils/patient";
import { saveConsulta, fetchConsultas, fetchAllConsultas } from "./lib/api-client";
import { isFullConsulta } from "./lib/consultaSummary";
import { useUnloadGuard } from "./hooks/useUnloadGuard";
import { installTabDiagnostics } from "./lib/tabDiagnostics";

// --- COMPONENT IMPORTS ---
import { TrendingUp, Columns3 } from "lucide-react";
import { SmartFollowUp } from "./components/SmartFollowUp";
import { PatientPortalCard } from "./components/PatientPortalCard";
import { Toast, ConfirmDialog } from "./components/ui";
import { TrashBanner } from "./components/TrashBanner";
import { DataBox } from "./components/DataBox";
import { MedicalReportPrint } from "./components/MedicalReportPrint";
import { LabTrendsModal } from "./components/LabTrendsModal";
import { ConsultaCompareModal } from "./components/ConsultaCompareModal";
import { CrmPanel } from "./components/CrmPanel";
import { CrmInboxCard } from "./components/CrmInboxCard";
import { appendToLayer } from "./lib/examFormat";
import {
  PinLogin,
  PatientSwitcher,
  PatientSnapshot,
  DataSourcesStatus,
  ConsultaHistory,
  HeaderBar,
  GenerationButtons,
  EnginePanel,
  CopilotChat,
  SettingsDrawer,
  FullscreenEditor,
  OutputPanel,
  ErrorBoundary,
  AnamneseForm,
} from "./components";

// --- HOOK IMPORTS ---
import {
  useSessionPersistence,
  usePatientManagement,
  useGenerationWorkflow,
  useCopilotChat,
  useExportHandlers,
  useEngineStatus,
  useFileImport,
  useEditAudit,
  useCronogramaSync,
} from "./hooks";

// --- MAIN PAGE ---

export default function Home() {
  // --- AUTH STATE ---
  const [authenticated, setAuthenticated] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    const isAuth = sessionStorage.getItem("kai-authenticated") === "true";
    setAuthenticated(isAuth);
    setAuthChecked(true);
  }, []);

  // --- CORE STATE ---
  const [toast, setToast] = useState<ToastState>(null);
  const [inputs, setInputs] = useState<ClinicalData>({ anamnese: "", bioimpedancia: "", laboratoriais: "", genetica: "", wearable: "" });
  const [outputs, setOutputs] = useState<ClinicalOutputs>({ analise: "", conduta: "", receita: "" });
  const [patientProfile, setPatientProfile] = useState<PatientProfile>({ name: "", age: "", sex: "", cpf: "", birthDate: "" });
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [showLabTrends, setShowLabTrends] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [fullscreenPanel, setFullscreenPanel] = useState<'analise' | 'conduta' | 'receita' | 'copilot' | 'bioimpedancia' | 'laboratoriais' | 'genetica' | 'wearable' | null>(null);
  const [patients, setPatients] = useState<Record<string, PatientRecord>>({});
  const [currentPatientId, setCurrentPatientId] = useState<string | null>(null);

  // --- LAYOUT STATE ---
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message?: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  // Restore sidebar state; on narrow screens default to collapsed panels
  useEffect(() => {
    const left = localStorage.getItem("kai-left-collapsed");
    const right = localStorage.getItem("kai-right-collapsed");
    const narrow = window.innerWidth < 1280;
    setLeftCollapsed(left !== null ? left === "1" : narrow && window.innerWidth < 1100);
    setRightCollapsed(right !== null ? right === "1" : narrow);
  }, []);

  const toggleLeft = useCallback(() => {
    setLeftCollapsed((prev) => {
      localStorage.setItem("kai-left-collapsed", prev ? "0" : "1");
      return !prev;
    });
  }, []);

  const toggleRight = useCallback(() => {
    setRightCollapsed((prev) => {
      localStorage.setItem("kai-right-collapsed", prev ? "0" : "1");
      return !prev;
    });
  }, []);

  // --- CONSULTA STATE ---
  // Summaries for every patient (sidebar), full snapshots only for the open patient
  const [consultasMap, setConsultasMap] = useState<Record<string, ConsultaEntry[]>>({});
  const currentPatientIdRef = useRef(currentPatientId);
  useEffect(() => {
    currentPatientIdRef.current = currentPatientId;
  }, [currentPatientId]);
  const [isSavingConsulta, setIsSavingConsulta] = useState(false);

  const handleSaveConsulta = useCallback(async () => {
    if (!currentPatientId) {
      setToast({ message: "Nenhum paciente selecionado", type: "error" });
      return;
    }
    const hasInputs = Object.values(inputs).some(v => v.trim() !== "");
    const hasOutputs = Object.values(outputs).some(v => v.trim() !== "");
    if (!hasInputs && !hasOutputs) {
      setToast({ message: "Nada para salvar. Preencha os dados do paciente primeiro.", type: "error" });
      return;
    }

    const violations = [
      ...checkClinicalRules(outputs.analise, patientProfile.sex).map(v => ({ ...v, source: "analise" as const })),
      ...checkClinicalRules(outputs.conduta, patientProfile.sex).map(v => ({ ...v, source: "conduta" as const })),
    ];
    if (violations.length > 0) {
      for (const v of violations) {
        logRuleViolation({
          patientId: currentPatientId,
          patientName: patientProfile.name,
          source: v.source,
          ruleId: v.rule.id,
          matchedTerm: v.matchedTerm,
        });
      }
      const first = violations[0];
      setToast({
        message: `Salvamento bloqueado: documento contém o termo proibido "${first.matchedTerm}" (regra ${first.rule.id}). Corrija antes de salvar.`,
        type: "error",
      });
      return;
    }

    setIsSavingConsulta(true);
    try {
      const result = await saveConsulta(currentPatientId, {
        inputs,
        outputs,
        engineStatus,
        notes: "",
      });
      if (result.success && result.consulta) {
        setConsultasMap(prev => ({
          ...prev,
          [currentPatientId]: [result.consulta!, ...(prev[currentPatientId] || [])],
        }));
        setToast({ message: "Consulta salva no prontuario", type: "success" });
      } else {
        setToast({ message: result.error || "Erro desconhecido ao salvar consulta", type: "error" });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setToast({ message: `Sem conexao com o servidor: ${message}`, type: "error" });
    } finally {
      setIsSavingConsulta(false);
    }
  }, [currentPatientId, inputs, outputs, engineStatus, setToast, patientProfile.sex, patientProfile.name]);

  const handleSetPatientFolder = useCallback((patientId: string, folder: string | undefined) => {
    setPatients(prev => {
      const patient = prev[patientId];
      if (!patient) return prev;
      return { ...prev, [patientId]: { ...patient, folder, updatedAt: new Date().toISOString() } };
    });
  }, [setPatients]);

  // Load consulta summaries for all patients on startup
  const [consultasLoaded, setConsultasLoaded] = useState(false);
  useEffect(() => {
    if (consultasLoaded) return;
    fetchAllConsultas().then(grouped => {
      if (Object.keys(grouped).length > 0) {
        setConsultasMap(grouped);
      }
      setConsultasLoaded(true);
    }).catch(() => setConsultasLoaded(true));
  }, [consultasLoaded]);

  // Load the full snapshots for the open patient (also covers a failed batch load)
  const fullConsultasRequestedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!consultasLoaded || !currentPatientId) return;
    const entries = consultasMap[currentPatientId];
    if (entries && entries.every(isFullConsulta)) return;
    if (fullConsultasRequestedRef.current.has(currentPatientId)) return;
    fullConsultasRequestedRef.current.add(currentPatientId);
    fetchConsultas(currentPatientId).then(consultas => {
      if (consultas.length > 0) {
        setConsultasMap(prev => ({ ...prev, [currentPatientId]: consultas }));
      } else {
        // Nothing saved, or the request failed: allow a retry later
        fullConsultasRequestedRef.current.delete(currentPatientId);
      }
    });
  }, [currentPatientId, consultasLoaded, consultasMap]);

  const currentConsultas = useMemo<Consulta[]>(
    () => (currentPatientId ? (consultasMap[currentPatientId] || []).filter(isFullConsulta) : []),
    [consultasMap, currentPatientId]
  );

  // --- HOOKS ---
  const { updateEngineStatus } = useEngineStatus(inputs, settings, setEngineStatus);
  const { handleImport, loadingImport } = useFileImport(inputs, setInputs, setToast);

  const { setOriginalOutputs, handleOutputBlur } =
    useEditAudit(outputs, patientProfile.name, currentPatientId);

  const { canSyncCronograma, isSyncingCronograma, handleSyncCronograma } =
    useCronogramaSync(outputs, currentPatientId, setOutputs, setToast);

  const { saveStatus } = useSessionPersistence(
    { inputs, outputs, patientProfile, chatMessages, engineStatus, patients, currentPatientId, settings },
    { setInputs, setOutputs, setPatientProfile, setChatMessages, setEngineStatus, setPatients, setCurrentPatientId, setSettings }
  );

  const {
    showPatientSwitcher, setShowPatientSwitcher,
    editingPatientId, editingPatientName, setEditingPatientName,
    sortedPatients,
    handleCreateNewPatient, handleSwitchPatient, handleDeletePatient,
    handleStartRename, handleSaveRename, handleCancelRename,
    sortedTrashedPatients, trashBanner, handleUndoTrash,
    handleRestorePatient, handlePermanentDelete, handlePermanentDeleteAll,
  } = usePatientManagement(
    { patients, currentPatientId },
    { setPatients, setCurrentPatientId, setInputs, setOutputs, setPatientProfile, setChatMessages, setEngineStatus, setToast }
  );

  const handleLoadConsulta = useCallback(async (entry: ConsultaEntry) => {
    // Always load a consulta into its own patient's chart — switching first
    // prevents autosave from writing one patient's data into another's record
    if (entry.patientId !== currentPatientId) {
      const target = patients[entry.patientId];
      if (!target || target.deletedAt) {
        setToast({ message: "Paciente desta consulta não está ativo", type: "error" });
        return;
      }
      handleSwitchPatient(entry.patientId);
    }

    // Sidebar rows for other patients are summaries; fetch the snapshot on demand
    let consulta: Consulta | undefined = isFullConsulta(entry) ? entry : undefined;
    if (!consulta) {
      const full = await fetchConsultas(entry.patientId);
      if (full.length > 0) {
        setConsultasMap(prev => ({ ...prev, [entry.patientId]: full }));
      }
      consulta = full.find(c => c.id === entry.id);
      if (!consulta) {
        setToast({ message: "Não foi possível carregar a consulta", type: "error" });
        return;
      }
      // The doctor may have opened another patient while the snapshot was loading
      if (currentPatientIdRef.current !== entry.patientId) return;
    }

    setInputs(consulta.inputs);
    setOutputs(consulta.outputs);
    if (consulta.engineStatus) setEngineStatus(consulta.engineStatus);
    setToast({
      message: `Consulta de ${new Date(consulta.timestamp).toLocaleDateString("pt-BR")} carregada`,
      type: "info",
    });
  }, [currentPatientId, patients, handleSwitchPatient, setInputs, setOutputs, setEngineStatus, setToast]);

  const {
    chatInput, setChatInput, isChatLoading, handleSendMessage,
    streamingId, suggestions, undoableIds, handleRetry, handleUndoEdits,
  } = useCopilotChat({
    inputs, outputs, engineStatus, chatMessages,
    setChatMessages, setOutputs, setToast,
  });

  const {
    blockedAnalise, blockedConduta, blockedReceita,
    isRunningAnalise, handleRunAnalise, handleStopAnalise,
    isRunningConduta, handleRunConduta, handleStopConduta,
    isRunningReceita, handleRunReceita, handleStopReceita,
    previousOutputs, handleRestoreOutput, thinkingPreview,
  } = useGenerationWorkflow({
    inputs, outputs, setOutputs, setOriginalOutputs, setToast,
    currentPatientId, patientName: patientProfile.name, patientSex: patientProfile.sex,
    engineStatus, onEngineUpdate: updateEngineStatus,
  });

  const {
    showExportDropdown, setShowExportDropdown,
    prescriptionContent,
    handleExportClinical, handleExportPrescription,
  } = useExportHandlers({
    outputs, currentPatientId, patientName: patientProfile.name, patientSex: patientProfile.sex, setToast,
  });

  // Ask before the tab closes/reloads while a generation, import or PDF build is running
  useUnloadGuard(
    isRunningAnalise || isRunningConduta || isRunningReceita || !!loadingImport
  );

  // --- EFFECTS ---
  // Records how the tab is lost on the doctor's Safari and blocks page-level window.close()
  useEffect(() => {
    installTabDiagnostics();
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;

      // Cmd/Ctrl+S: salvar consulta
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSaveConsulta();
        return;
      }

      // Cmd/Ctrl+Enter: run the next pending generation step
      if (mod && e.key === "Enter") {
        e.preventDefault();
        if (isRunningAnalise || isRunningConduta || isRunningReceita) return;
        if (!outputs.analise.trim()) handleRunAnalise();
        else if (!outputs.conduta.trim()) handleRunConduta();
        else if (!outputs.receita.trim()) handleRunReceita();
        else setToast({ message: "Análise, Conduta e Receita já geradas", type: "info" });
        return;
      }

      // Esc: close whatever is open
      if (e.key === "Escape") {
        setFullscreenPanel(null);
        setShowSettings(false);
        setShowLabTrends(false);
        setShowCompare(false);
        setShowPatientSwitcher(false);
        setShowExportDropdown(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  });

  useEffect(() => {
    const text = inputs.anamnese;
    if (!text) return;
    const demographics = extractDemographics(text);
    const nomeMatch = text.match(/^Nome:\s*(.+)$/m);
    const nomeTrimmed = nomeMatch?.[1]?.trim();
    setPatientProfile(prev => ({
      ...prev,
      // Pre-fill only: the anamnese "Nome:" line mirrors the Paciente column
      // (AnamneseForm writes it from profile.name), so letting it overwrite a
      // non-empty name made the two ping-pong while typing (flicker / max update depth).
      name: prev.name || nomeTrimmed || "",
      age: demographics.age?.value?.toString() || prev.age,
      // One-time convenience pre-fill only — once set (manually or by a prior
      // extraction), never silently overwritten by a stray regex match
      // elsewhere in the anamnese text. Sex now gates generation, so it must
      // only ever change via the doctor's deliberate selection.
      sex: !prev.sex && demographics.sex ? (demographics.sex.value === "M" ? "Masculino" : "Feminino") : prev.sex,
      cpf: demographics.cpf?.value || prev.cpf,
      birthDate: demographics.birthDate?.value || prev.birthDate,
    }));
  }, [inputs.anamnese]);

  // Deterministic, non-LLM safety net — recomputed on every render so it
  // always reflects the current (possibly hand-edited) text, never stale.
  const analiseViolations = checkClinicalRules(outputs.analise, patientProfile.sex);
  const condutaViolations = checkClinicalRules(outputs.conduta, patientProfile.sex);

  // --- RENDER ---
  const compact = settings.ui.compactView;

  // Show nothing while checking auth
  if (!authChecked) {
    return <div className="min-h-screen bg-white dark:bg-slate-900" />;
  }

  // Show PIN login if not authenticated
  if (!authenticated) {
    return <PinLogin onSuccess={() => setAuthenticated(true)} />;
  }

  const gridCols = [
    !leftCollapsed && (compact ? "240px" : "280px"),
    "minmax(0,1fr)",
    !rightCollapsed && (compact ? "300px" : "360px"),
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <div
        data-density={compact ? "compact" : "comfortable"}
        className="min-h-screen text-slate-800 dark:text-slate-200 font-sans print:hidden overflow-hidden relative bg-white dark:bg-slate-900 transition-colors duration-300"
      >
        {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} onCancel={toast.onCancel} />}
        {trashBanner && (
          <TrashBanner
            patientName={trashBanner.patientName}
            onUndo={() => handleUndoTrash(trashBanner.patientId)}
          />
        )}

        <div className="relative h-dvh flex flex-col p-3 compact:p-2">
          <div className="grid h-full gap-4 compact:gap-3" style={{ gridTemplateColumns: gridCols }}>

            {/* LEFT: SNAPSHOT */}
            {!leftCollapsed && (
            <ErrorBoundary fallbackLabel="Painel do Paciente">
            <aside className="no-print h-full min-h-0 overflow-visible flex flex-col">
              <div className="rounded-2xl bg-slate-50/80 dark:bg-slate-800/80 backdrop-blur-xl border border-slate-200/40 dark:border-slate-700/40 shadow-sm flex-1 overflow-y-auto overflow-x-visible transition-colors duration-300 p-6 compact:p-4">
                <PatientSwitcher
                  isOpen={showPatientSwitcher}
                  onToggle={() => setShowPatientSwitcher(!showPatientSwitcher)}
                  currentPatientId={currentPatientId}
                  patients={patients}
                  sortedPatients={sortedPatients}
                  editingPatientId={editingPatientId}
                  editingPatientName={editingPatientName}
                  onEditingNameChange={setEditingPatientName}
                  onCreateNew={handleCreateNewPatient}
                  onSwitch={handleSwitchPatient}
                  onStartRename={handleStartRename}
                  onSaveRename={handleSaveRename}
                  onCancelRename={handleCancelRename}
                  onDelete={handleDeletePatient}
                  consultas={consultasMap}
                  onLoadConsulta={handleLoadConsulta}
                  onSetPatientFolder={handleSetPatientFolder}
                  trashedPatients={sortedTrashedPatients}
                  onRestorePatient={handleRestorePatient}
                  onPermanentDelete={handlePermanentDelete}
                  onPermanentDeleteAll={handlePermanentDeleteAll}
                />
                <CrmPanel
                  onSelectPatient={(kaufId) => {
                    if (patients[kaufId]) handleSwitchPatient(kaufId);
                  }}
                />
                <PatientSnapshot profile={patientProfile} onProfileChange={setPatientProfile} />
                <DataSourcesStatus inputs={inputs} />
                <ConsultaHistory
                  consultas={currentConsultas}
                  onLoadConsulta={handleLoadConsulta}
                />
                <button
                  onClick={() => setShowLabTrends(true)}
                  className="no-print w-full flex items-center gap-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)] hover:border-slate-200 dark:hover:border-slate-600 text-left transition-all p-4 compact:p-3"
                >
                  <TrendingUp className="w-4 h-4 text-brand-600 dark:text-brand-400" />
                  <span className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Evolução Laboratorial
                  </span>
                </button>
                <button
                  onClick={() => setShowCompare(true)}
                  className="no-print w-full flex items-center gap-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)] hover:border-slate-200 dark:hover:border-slate-600 text-left transition-all p-4 compact:p-3"
                >
                  <Columns3 className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />
                  <span className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Comparar Consultas
                  </span>
                </button>
                <SmartFollowUp
                  consultas={currentConsultas}
                  currentInputs={inputs}
                  engineStatus={engineStatus}
                />
                <CrmInboxCard
                  key={currentPatientId ?? "none"}
                  patientId={currentPatientId}
                  onAppend={(field, text) =>
                    setInputs({ ...inputs, [field]: appendToLayer(inputs[field], text) })
                  }
                  setToast={setToast}
                />
                <PatientPortalCard
                  patientId={currentPatientId}
                  profile={patientProfile}
                  outputs={outputs}
                  consultas={currentConsultas}
                  onSaveConsulta={handleSaveConsulta}
                  isSavingConsulta={isSavingConsulta}
                  setToast={setToast}
                />
              </div>
            </aside>
            </ErrorBoundary>
            )}

            {/* CENTER: ENGINE */}
            <ErrorBoundary fallbackLabel="Painel Principal">
            <main className="flex flex-col h-full overflow-hidden no-scrollbar">
              <HeaderBar
                showExportDropdown={showExportDropdown}
                onToggleExportDropdown={() => setShowExportDropdown(!showExportDropdown)}
                onExportClinical={handleExportClinical}
                onExportPrescription={handleExportPrescription}
                onClearSession={() => {
                  // Switch to an unsaved blank draft rather than blanking the current
                  // patient in place, which would autosave over their record
                  setConfirmDialog({
                    title: "Limpar a tela?",
                    message: "A tela será limpa. O paciente atual permanece salvo.",
                    confirmLabel: "Limpar",
                    onConfirm: () => {
                      localStorage.removeItem("kai-session");
                      setCurrentPatientId(createBlankPatient().id);
                      setInputs({ anamnese: "", bioimpedancia: "", laboratoriais: "", genetica: "", wearable: "" });
                      setOutputs({ analise: "", conduta: "", receita: "" });
                      setPatientProfile({ name: "", age: "", sex: "", cpf: "", birthDate: "" });
                      setChatMessages([]);
                      setEngineStatus(null);
                      setConfirmDialog(null);
                    },
                  });
                }}
                onOpenSettings={() => setShowSettings(true)}
                onSaveConsulta={handleSaveConsulta}
                isSavingConsulta={isSavingConsulta}
                saveStatus={saveStatus}
                leftCollapsed={leftCollapsed}
                rightCollapsed={rightCollapsed}
                onToggleLeft={toggleLeft}
                onToggleRight={toggleRight}
              />

              <div className="flex-1 overflow-y-auto pr-2 space-y-8 pb-10 compact:space-y-4 compact:pb-6">
                {/* Input boxes */}
                <section className="no-print">
                  <div className="flex items-center gap-3 mb-4 compact:mb-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-500"></span>
                    <span className="text-2xs font-semibold uppercase text-slate-400 dark:text-slate-500 tracking-wider">Inputs Clínicos</span>
                  </div>
                  <AnamneseForm
                    value={inputs.anamnese}
                    linked={{
                      nome: patientProfile.name,
                      sexo: isValidSex(patientProfile.sex) ? patientProfile.sex : "",
                      idade: ageFromBirthDate(patientProfile.birthDate) ?? "",
                    }}
                    onChange={(v) => setInputs((p) => ({ ...p, anamnese: v }))}
                    onImport={(f) => handleImport(f, "anamnese")}
                    isLoading={loadingImport === "anamnese"}
                  />
                  <div className="grid grid-cols-2 gap-4 compact:gap-2">
                    {(["bioimpedancia", "laboratoriais", "genetica", "wearable"] as const).map((key) => (
                      <DataBox key={key} title={key} value={inputs[key]} onChange={(v) => setInputs(p => ({...p, [key]: v}))} onImport={(f) => handleImport(f, key)} onMaximize={() => setFullscreenPanel(key)} isLoading={loadingImport === key} />
                    ))}
                  </div>
                </section>

                <GenerationButtons
                  isRunningAnalise={isRunningAnalise} analiseBlocked={blockedAnalise()} onRunAnalise={handleRunAnalise} onStopAnalise={handleStopAnalise}
                  isRunningConduta={isRunningConduta} condutaBlocked={blockedConduta()} onRunConduta={handleRunConduta} onStopConduta={handleStopConduta}
                  isRunningReceita={isRunningReceita} receitaBlocked={blockedReceita()} onRunReceita={handleRunReceita} onStopReceita={handleStopReceita}
                />

                {/* Output panels */}
                <section className="print-report animate-slide-up space-y-6 compact:space-y-3">
                  <OutputPanel
                    label="Análise Clínica Integrada"
                    color="emerald"
                    dataBoxTitle="Tese Fisiológica"
                    value={outputs.analise}
                    onChange={v => setOutputs(p => ({...p, analise: v}))}
                    onBlur={() => handleOutputBlur("analise")}
                    onFullscreen={() => setFullscreenPanel('analise')}
                    minHeight={compact ? "min-h-[350px]" : "min-h-[600px]"}
                    isRunning={isRunningAnalise}
                    thinkingText={thinkingPreview.analise}
                    canRestore={!!previousOutputs.analise && previousOutputs.analise !== outputs.analise}
                    onRestore={() => handleRestoreOutput("analise")}
                    violations={analiseViolations}
                  />
                  <OutputPanel
                    label="Conduta & Planejamento"
                    color="indigo"
                    dataBoxTitle="Plano Terapêutico"
                    value={outputs.conduta}
                    onChange={v => setOutputs(p => ({...p, conduta: v}))}
                    onBlur={() => handleOutputBlur("conduta")}
                    onFullscreen={() => setFullscreenPanel('conduta')}
                    minHeight={compact ? "min-h-[180px]" : "min-h-[300px]"}
                    isRunning={isRunningConduta}
                    thinkingText={thinkingPreview.conduta}
                    canRestore={!!previousOutputs.conduta && previousOutputs.conduta !== outputs.conduta}
                    onRestore={() => handleRestoreOutput("conduta")}
                    violations={condutaViolations}
                  />
                  <OutputPanel
                    label="Receita Médica"
                    color="rose"
                    dataBoxTitle="Prescrição para Farmácia"
                    value={outputs.receita}
                    onChange={v => setOutputs(p => ({...p, receita: v}))}
                    onBlur={() => handleOutputBlur("receita")}
                    onFullscreen={() => setFullscreenPanel('receita')}
                    minHeight={compact ? "min-h-[180px]" : "min-h-[300px]"}
                    isRunning={isRunningReceita}
                    thinkingText={thinkingPreview.receita}
                    canRestore={!!previousOutputs.receita && previousOutputs.receita !== outputs.receita}
                    onRestore={() => handleRestoreOutput("receita")}
                    canSyncCronograma={canSyncCronograma}
                    isSyncingCronograma={isSyncingCronograma}
                    onSyncCronograma={handleSyncCronograma}
                  />
                </section>
              </div>
            </main>
            </ErrorBoundary>

            {/* RIGHT: KAUAI ASSISTANT */}
            {!rightCollapsed && (
            <ErrorBoundary fallbackLabel="KAUAI Assistant">
            <aside className="no-print h-full flex flex-col rounded-2xl compact:rounded-xl border border-ai-100/60 dark:border-ai-900/60 bg-ai-50/60 dark:bg-ai-950/40 backdrop-blur-xl shadow-xl shadow-ai-200/30 dark:shadow-ai-900/20 overflow-hidden transition-colors duration-300">
              <div className="flex-shrink-0 max-h-[45%] overflow-y-auto border-b border-slate-100 dark:border-slate-700 bg-white/40 dark:bg-slate-800/40 shadow-sm z-10 p-5 compact:p-3">
                <EnginePanel engineStatus={engineStatus} settings={settings} />
              </div>
              <CopilotChat
                messages={chatMessages}
                input={chatInput}
                onInputChange={setChatInput}
                onSend={handleSendMessage}
                isLoading={isChatLoading}
                streamingId={streamingId}
                suggestions={suggestions}
                undoableIds={undoableIds}
                onRetry={handleRetry}
                onUndoEdits={handleUndoEdits}
                onClearChat={() => setChatMessages([])}
                onOpenFullscreen={() => setFullscreenPanel('copilot')}
              />
            </aside>
            </ErrorBoundary>
            )}

            {/* MODALS & OVERLAYS */}
            <LabTrendsModal
              isOpen={showLabTrends}
              onClose={() => setShowLabTrends(false)}
              consultas={currentConsultas}
              currentLabText={inputs.laboratoriais}
              currentInputs={inputs}
              patientName={patientProfile.name}
              patientSex={patientProfile.sex}
              patientAge={patientProfile.age}
              phase={engineStatus?.phase}
            />
            <ConsultaCompareModal
              isOpen={showCompare}
              onClose={() => setShowCompare(false)}
              consultas={currentConsultas}
              currentInputs={inputs}
              currentOutputs={outputs}
              patientName={patientProfile.name}
            />
            <SettingsDrawer
              isOpen={showSettings}
              onClose={() => setShowSettings(false)}
              settings={settings}
              onSettingsChange={setSettings}
              auditStats={getAuditStats()}
              onExportAuditLog={() => {
                const logJson = exportAuditLog();
                const blob = new Blob([logJson], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `audit-log-${new Date().toISOString().split("T")[0]}.json`;
                a.click();
                URL.revokeObjectURL(url);
                setToast({ message: "Log de auditoria exportado", type: "success" });
              }}
            />


            <FullscreenEditor
              panel={fullscreenPanel}
              onClose={() => setFullscreenPanel(null)}
              outputs={outputs}
              onOutputChange={(field, value) => setOutputs(p => ({ ...p, [field]: value }))}
              inputs={inputs}
              onInputChange={(field, value) => setInputs(p => ({ ...p, [field]: value }))}
              chatMessages={chatMessages}
              chatInput={chatInput}
              onChatInputChange={setChatInput}
              onSendMessage={handleSendMessage}
              isChatLoading={isChatLoading}
              chatStreamingId={streamingId}
              chatSuggestions={suggestions}
              chatUndoableIds={undoableIds}
              onChatRetry={handleRetry}
              onChatUndoEdits={handleUndoEdits}
              onClearChat={() => setChatMessages([])}
            />

            <ConfirmDialog
              open={!!confirmDialog}
              title={confirmDialog?.title ?? ""}
              message={confirmDialog?.message}
              confirmLabel={confirmDialog?.confirmLabel}
              danger={confirmDialog?.danger}
              onConfirm={() => confirmDialog?.onConfirm()}
              onCancel={() => setConfirmDialog(null)}
            />

          </div>
        </div>
      </div>

      <MedicalReportPrint profile={patientProfile} outputs={outputs} prescriptionVersion={prescriptionContent} />
    </>
  );
}
