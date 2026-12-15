/// <reference lib="webworker" />
import { recipeServicesOf, recipeSettingsJsonSchema, ServiceRecipes } from "@sbx/contract";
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
    command: { title: "Outputs", command: "editor.action.triggerSuggest" },
  }));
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
  const referenceCompletions = serviceReferenceCompletions(document.getText(), linePrefix);
  if (referenceCompletions !== undefined) return [...referenceCompletions];
  return yamlLanguageService.doComplete(document, position, false);
});

connection.onHover(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (document === undefined) return null;
  return yamlLanguageService.doHover(document, position);
});

/** Until the editor sends the organization's services, the `service:` lines get no notes. */
let recipeServiceContext = Option.none<RecipeServiceContext>();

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
