/// <reference lib="webworker" />
import { checkRecipe, RecipeFileNames } from "@sbx/contract";
import { DockerfileLanguageServiceFactory } from "dockerfile-language-service";
import * as Schema from "effect/Schema";
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  createConnection,
  type Diagnostic,
  DiagnosticSeverity,
  TextDocuments,
  TextDocumentSyncKind,
} from "vscode-languageserver/browser";
import { TextDocument } from "vscode-languageserver-textdocument";

// Docker's own completion, hover and syntax errors, plus sbx's rules for a recipe's Dockerfile as
// errors of the same kind, so the editor has one source of diagnostics.

const isAllowedInstruction = Schema.is(Schema.Literals(["FROM", "RUN", "ENV", "WORKDIR"]));

if (!(self instanceof DedicatedWorkerGlobalScope))
  throw new Error("This runs as a dedicated worker.");
const connection = createConnection(new BrowserMessageReader(self), new BrowserMessageWriter(self));
const documents = new TextDocuments(TextDocument);
const dockerfileLanguageService = DockerfileLanguageServiceFactory.createLanguageService();

connection.onInitialize(() => ({
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: { triggerCharacters: [" ", "-", "="] },
    hoverProvider: true,
  },
}));

connection.onCompletion(async ({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (document === undefined) return [];
  const completionItems = await dockerfileLanguageService.computeCompletionItems(
    document.getText(),
    position,
  );
  // Instructions a recipe can't use aren't offered.
  return completionItems.filter(
    (completionItem) =>
      !/^[A-Z]+$/u.test(completionItem.label) || isAllowedInstruction(completionItem.label),
  );
});

connection.onHover(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (document === undefined) return null;
  return dockerfileLanguageService.computeHover(document.getText(), position);
});

documents.onDidChangeContent(({ document }) => {
  const text = document.getText();
  const lines = text.split("\n");
  const sbxDiagnostics: Array<Diagnostic> = checkRecipe({ dockerfile: text, sbxYaml: "" })
    .filter((recipeIssue) => recipeIssue.file === RecipeFileNames.Dockerfile)
    .map((recipeIssue) => ({
      range: {
        start: { line: recipeIssue.line - 1, character: 0 },
        end: { line: recipeIssue.line - 1, character: lines[recipeIssue.line - 1]?.length ?? 0 },
      },
      severity: DiagnosticSeverity.Error,
      source: "sbx",
      message: recipeIssue.message,
    }));
  const sbxLines = new Set(sbxDiagnostics.map((diagnostic) => diagnostic.range.start.line));
  // Where sbx already says what is wrong with a line, Docker's own words about it would repeat it.
  const dockerDiagnostics = dockerfileLanguageService
    .validate(text)
    .filter((diagnostic) => !sbxLines.has(diagnostic.range.start.line));
  void connection.sendDiagnostics({
    uri: document.uri,
    version: document.version,
    diagnostics: [...sbxDiagnostics, ...dockerDiagnostics],
  });
});

documents.listen(connection);
connection.listen();
