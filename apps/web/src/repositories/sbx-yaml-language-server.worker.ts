/// <reference lib="webworker" />
import {
  PreviewPart,
  recipePreviewNamesOf,
  recipeServicesOf,
  recipeSettingsJsonSchema,
  SandboxFact,
  ServiceRecipes,
} from "@sbx/contract";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  type CompletionItem,
  CompletionItemKind,
  createConnection,
  type Diagnostic,
  DiagnosticSeverity,
  type Position,
  TextDocuments,
  TextDocumentSyncKind,
} from "vscode-languageserver/browser";
import { TextDocument } from "vscode-languageserver-textdocument";
import { getLanguageService } from "yaml-language-server";

import {
  RecipeServiceContext,
  serviceAccountNotes,
  ServiceAccountNoteSeverities,
} from "./service-account-notes.ts";
import { serviceCompletions } from "./service-completions.ts";

// YAML's completion, hover and errors, against the JSON Schema of the same `RecipeSettings` the
// server decodes a saved recipe with.

const SCHEMA_URI = "sbx://recipe-settings.json";

if (!(self instanceof DedicatedWorkerGlobalScope))
  throw new Error("This runs as a dedicated worker.");
const connection = createConnection(new BrowserMessageReader(self), new BrowserMessageWriter(self));
const documents = new TextDocuments(TextDocument);
const RECIPE_SETTINGS_SCHEMA = JSON.stringify(recipeSettingsJsonSchema());

const yamlLanguageService = getLanguageService({
  schemaRequestService: (uri) => {
    if (uri === SCHEMA_URI) return Promise.resolve(RECIPE_SETTINGS_SCHEMA);
    return Promise.reject(new Error(`No schema at ${uri}`));
  },
  workspaceContext: {
    resolveRelativePath: (relativePath, resource) => new URL(relativePath, resource).href,
  },
});
yamlLanguageService.configure({
  validate: true,
  hover: true,
  completion: true,
  hoverSchemaSource: false,
});

// This server only ever opens sbx.yaml.
yamlLanguageService.registerCustomSchemaProvider(() => Promise.resolve(SCHEMA_URI));

/** `${services.` typed so far on the line: the recipe's names, then that service's outputs. */
const NAME_TYPED = /\$\{services\.([a-z0-9-]*)$/u;
const OUTPUT_TYPED = /\$\{services\.([a-z0-9-]+)\.(\w*)$/u;

const outputDetail = (secret: boolean) => {
  if (secret) return "secret";
  return "not secret";
};

const serviceReferenceCompletions = (
  sbxYaml: string,
  linePrefix: string,
): ReadonlyArray<CompletionItem> | undefined => {
  const recipeServices = recipeServicesOf(sbxYaml);
  const outputTyped = OUTPUT_TYPED.exec(linePrefix);
  if (outputTyped !== null) {
    const serviceId = recipeServices[outputTyped[1] ?? ""];
    if (serviceId === undefined) return [];
    return Object.entries(ServiceRecipes[serviceId].outputs).map(([output, definition]) => ({
      label: output,
      kind: CompletionItemKind.Property,
      detail: outputDetail(definition.secret),
      documentation: definition.description,
      insertText: `${output}}`,
    }));
  }
  if (!NAME_TYPED.test(linePrefix)) return undefined;
  return Object.entries(recipeServices).map(([name, serviceId]) => ({
    label: name,
    kind: CompletionItemKind.Module,
    detail: serviceId,
    insertText: `${name}.`,
  }));
};

const REFERENCE_KINDS = [
  { kind: "services", detail: "a service's output" },
  { kind: "previews", detail: "the sandbox's address for a port" },
  { kind: "variables", detail: "a repository environment variable" },
  { kind: "sandbox", detail: "the sandbox's id or branch" },
];
const KIND_TYPED = /\$\{(\w*)$/u;
const PREVIEW_NAME_TYPED = /\$\{previews\.([a-z0-9-]*)$/u;
const PREVIEW_PART_TYPED = /\$\{previews\.[a-z0-9-]+\.(\w*)$/u;
const SANDBOX_FACT_TYPED = /\$\{sandbox\.(\w*)$/u;

const PREVIEW_PART_DETAILS: Record<typeof PreviewPart.Type, string> = {
  url: "its address, https://<host>",
  host: "its host, for allowed hosts and cookie domains",
};
const SANDBOX_FACT_DETAILS: Record<typeof SandboxFact.Type, string> = {
  id: "the sandbox's id",
  branch: "the branch its checkout is on",
};

/** Completions for the other references: their kinds, preview names and parts, sandbox facts. */
const referenceCompletions = (
  sbxYaml: string,
  linePrefix: string,
): ReadonlyArray<CompletionItem> | undefined => {
  if (PREVIEW_PART_TYPED.test(linePrefix)) {
    return PreviewPart.literals.map((part) => ({
      label: part,
      kind: CompletionItemKind.Property,
      detail: PREVIEW_PART_DETAILS[part],
      insertText: `${part}}`,
    }));
  }
  if (PREVIEW_NAME_TYPED.test(linePrefix)) {
    return recipePreviewNamesOf(sbxYaml).map((name) => ({
      label: name,
      kind: CompletionItemKind.Module,
      detail: "preview",
      insertText: `${name}.`,
    }));
  }
  if (SANDBOX_FACT_TYPED.test(linePrefix)) {
    return SandboxFact.literals.map((fact) => ({
      label: fact,
      kind: CompletionItemKind.Property,
      detail: SANDBOX_FACT_DETAILS[fact],
      insertText: `${fact}}`,
    }));
  }
  if (!KIND_TYPED.test(linePrefix)) return undefined;
  return REFERENCE_KINDS.map(({ kind, detail }) => ({
    label: kind,
    kind: CompletionItemKind.Keyword,
    detail,
    insertText: `${kind}.`,
  }));
};

/** Until the editor sends the organization's services, nothing about its accounts is known. */
let recipeServiceContext = Option.none<RecipeServiceContext>();

/** A snippet's placeholder, `${1:0}` or `${1|a,b|}`: the editor would write the bar's as text. */
const PLACEHOLDER = /\$\{(\d+)[:|][^}]*\}/gu;

/**
 * The schema's completions without its noise: "object" and a second entry for a key that several
 * shapes allow, and placeholders such as a port of 0, which leave the cursor in an empty value.
 */
const schemaCompletions = async (textDocument: TextDocument, position: Position) => {
  const completionList = await yamlLanguageService.doComplete(textDocument, position, false);
  return completionList.items.flatMap((completionItem, index, all) => {
    const { label, textEdit } = completionItem;
    const isRepeated = all.findIndex((other) => other.label === label) < index;
    if (label === "object" || isRepeated) return [];
    if (textEdit === undefined) return [completionItem];
    const newText = textEdit.newText.replace(PLACEHOLDER, "$$$1");
    return [{ ...completionItem, textEdit: { ...textEdit, newText } }];
  });
};

const accountCompletions = (sbxYaml: string, position: Position) => {
  if (Option.isNone(recipeServiceContext)) return undefined;
  return serviceCompletions(sbxYaml, position, recipeServiceContext.value);
};

connection.onInitialize(() => ({
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: { triggerCharacters: [" ", ":", ".", "{"] },
    hoverProvider: true,
  },
}));

connection.onCompletion(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (document === undefined) return [];
  const linePrefix = document.getText({
    start: { line: position.line, character: 0 },
    end: position,
  });
  const completions =
    serviceReferenceCompletions(document.getText(), linePrefix) ??
    referenceCompletions(document.getText(), linePrefix) ??
    accountCompletions(document.getText(), position);
  if (completions !== undefined) return [...completions];
  return schemaCompletions(document, position);
});

connection.onHover(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (document === undefined) return null;
  return yamlLanguageService.doHover(document, position);
});

const NOTE_SEVERITIES = {
  [ServiceAccountNoteSeverities.Connected]: DiagnosticSeverity.Information,
  [ServiceAccountNoteSeverities.Warning]: DiagnosticSeverity.Warning,
  [ServiceAccountNoteSeverities.Error]: DiagnosticSeverity.Error,
};

const accountDiagnostics = (textDocument: TextDocument): Array<Diagnostic> => {
  if (Option.isNone(recipeServiceContext)) return [];
  return serviceAccountNotes(textDocument.getText(), recipeServiceContext.value).map((note) => ({
    range: { start: textDocument.positionAt(note.from), end: textDocument.positionAt(note.to) },
    severity: NOTE_SEVERITIES[note.severity],
    message: note.message,
  }));
};

const validate = async (textDocument: TextDocument) => {
  const diagnostics = await yamlLanguageService.doValidation(textDocument, false);
  // Saving refuses every one of them, so none is only a warning.
  for (const diagnostic of diagnostics) diagnostic.severity = DiagnosticSeverity.Error;
  void connection.sendDiagnostics({
    uri: textDocument.uri,
    version: textDocument.version,
    diagnostics: [...diagnostics, ...accountDiagnostics(textDocument)],
  });
};

documents.onDidChangeContent(({ document }) => validate(document));

connection.onDidChangeConfiguration(({ settings }) => {
  recipeServiceContext = Schema.decodeUnknownOption(RecipeServiceContext)(settings);
  for (const document of documents.all()) void validate(document);
});

documents.listen(connection);
connection.listen();
