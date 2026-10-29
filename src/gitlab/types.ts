export interface GitLabUser {
  id: number;
  name: string;
  username: string;
}

export interface GitLabMR {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string;
  state: 'opened' | 'closed' | 'merged' | 'locked';
  web_url: string;
  source_branch: string;
  target_branch: string;
  created_at: string;
  updated_at: string;
  author: GitLabUser;
  assignees: GitLabUser[];
  labels: string[];
  sha: string;
}

export interface GitLabMRDiffVersion {
  id: number;
  base_commit_sha: string;
  start_commit_sha: string;
  head_commit_sha: string;
  state: string;
  created_at: string;
}

export interface GitLabMRDiffVersionDetail extends GitLabMRDiffVersion {
  real_size: string;
  diffs: Array<{
    old_path: string;
    new_path: string;
    diff: string;
    collapsed: boolean;
    too_large: boolean;
  }>;
  commits: GitLabCommit[];
}

export interface GitLabCommit {
  id: string;
  parent_ids: string[];
}

export interface GitLabDiscussion {
  id: string;
  individual_note: boolean;
  notes: Array<{
    id: number;
    body: string;
    author: GitLabUser;
    created_at: string;
    updated_at: string;
    resolvable: boolean;
    resolved: boolean | null;
  }>;
}

export interface GitLabBranch {
  commit: { id: string };
}

export interface GitLabMRDiffRefs {
  diff_refs: {
    base_sha: string | null;
    start_sha: string | null;
    head_sha: string | null;
  } | null;
}

export interface GitLabDraftNote {
  id: number;
  note: string;
}

export interface GitLabDiff {
  old_path: string;
  new_path: string;
  a_mode: string;
  b_mode: string;
  new_file: boolean;
  renamed_file: boolean;
  deleted_file: boolean;
  diff: string;
  truncated?: boolean;
}

export interface GitLabNote {
  id: number;
  body: string;
  author: {
    id: number;
    name: string;
    username: string;
  };
  created_at: string;
  system: boolean;
  resolvable: boolean;
  resolved?: boolean;
}

export interface GitLabFile {
  file_name: string;
  file_path: string;
  size: number;
  encoding: string;
  content: string;
  content_sha256: string;
  ref: string;
  blob_id: string;
  last_commit_id: string;
}
