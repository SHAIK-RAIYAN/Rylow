/** Names small models often use for Rylow's tools. Only applied when the name is not a real tool. */
const ALIASES: Record<string, string> = {
  bash: "shell",
  sh: "shell",
  zsh: "shell",
  terminal: "shell",
  cmd: "shell",
  powershell: "shell",
  run_command: "shell",
  run_shell: "shell",
  execute: "shell",
  exec: "shell",
  execute_command: "shell",
  read: "read_file",
  cat: "read_file",
  view: "read_file",
  view_file: "read_file",
  open_file: "read_file",
  readfile: "read_file",
  write: "write_file",
  create_file: "write_file",
  writefile: "write_file",
  edit: "edit_file",
  str_replace: "edit_file",
  str_replace_editor: "edit_file",
  replace_in_file: "edit_file",
  editfile: "edit_file",
  patch: "apply_patch",
  ls: "list_dir",
  list_files: "list_dir",
  list_directory: "list_dir",
  listdir: "list_dir",
  find_files: "glob",
  search_files: "grep",
  search: "grep",
  ripgrep: "grep",
  rg: "grep",
  todo: "todo_write",
  todowrite: "todo_write",
  update_todos: "todo_write",
  rm: "delete_path",
  mv: "move_path",
  ask: "ask_user",
};

/** Maps a wrong tool name to the real one, or returns the name unchanged. */
export function resolveToolName(has: (name: string) => boolean, name: string): string {
  if (has(name)) return name;
  const key = name
    .trim()
    .toLowerCase()
    .replace(/[-\s.]/g, "_");
  if (has(key)) return key;
  const alias = ALIASES[key];
  return alias && has(alias) ? alias : name;
}
