// Every message category of this language. The categories (and their keys)
// must be the same in every language: see i18n/locales.ts.
import type { Messages } from "@/i18n/messages";
import common from "./common.json";
import auth from "./auth.json";
import validation from "./validation.json";
import navigation from "./navigation.json";
import home from "./home.json";
import dashboard from "./dashboard.json";
import forms from "./forms.json";
import builder from "./builder.json";
import submissions from "./submissions.json";
import exam from "./exam.json";
import employees from "./employees.json";
import organisation from "./organisation.json";
import roles from "./roles.json";
import profile from "./profile.json";
import publicForm from "./publicForm.json";
import notifications from "./notifications.json";
import audit from "./audit.json";
import files from "./files.json";
import table from "./table.json";
import customers from "./customers.json";
import imports from "./imports.json";
import results from "./results.json";
import print from "./print.json";
import workflows from "./workflows.json";
import workflowCanvas from "./workflowCanvas.json";
import workflowSettings from "./workflowSettings.json";
import tasks from "./tasks.json";
import visualisation from "./visualisation.json";
import health from "./health.json";
import dataTables from "./dataTables.json";

const messages: Messages = {
  common,
  auth,
  validation,
  navigation,
  home,
  dashboard,
  forms,
  builder,
  submissions,
  exam,
  employees,
  organisation,
  roles,
  profile,
  publicForm,
  notifications,
  audit,
  files,
  table,
  customers,
  imports,
  results,
  print,
  workflows,
  workflowCanvas,
  workflowSettings,
  tasks,
  visualisation,
  health,
  dataTables,
};

export default messages;
