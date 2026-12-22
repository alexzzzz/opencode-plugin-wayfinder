/**
 * GitHub payload parsing, shared by the TUI source and the desktop GUI source.
 *
 * One `gh api graphql` request returns the map issue and every sub-issue with its
 * state, labels, assignee and blockers. This module is pure: no process, network or
 * repository behind it, so fixtures can pin labels, outcomes and warnings.
 */
import type { MapGraph } from "./model.ts";
export declare const GRAPHQL = "query($owner:String!,$repo:String!,$n:Int!){\n  repository(owner:$owner,name:$repo){\n    issue(number:$n){\n      number title state stateReason url\n      subIssues(first:100){\n        totalCount\n        nodes{\n          number title state stateReason url\n          labels(first:20){totalCount nodes{name}}\n          assignees(first:5){totalCount nodes{login}}\n          blockedBy(first:30){totalCount nodes{number state}}\n        }\n      }\n    }\n  }\n}";
/** A collection as the GraphQL query asks for it: one page of nodes beside its total. */
export interface GithubCollection<T> {
    totalCount?: number;
    nodes: T[];
}
export interface GithubIssueNode {
    number: number;
    title: string;
    state: "OPEN" | "CLOSED";
    /** How GitHub closed it: `NOT_PLANNED` is a ticket closed without the work. */
    stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
    url: string;
    labels: GithubCollection<{
        name: string;
    }>;
    assignees: GithubCollection<{
        login: string;
    }>;
    blockedBy: GithubCollection<{
        number: number;
        state: "OPEN" | "CLOSED";
    }>;
}
export interface GithubMapIssue {
    number: number;
    title: string;
    state: "OPEN" | "CLOSED";
    stateReason?: "COMPLETED" | "NOT_PLANNED" | "REOPENED" | null;
    url: string;
    subIssues: GithubCollection<GithubIssueNode>;
}
export interface GithubPayload {
    data?: {
        repository?: {
            issue?: GithubMapIssue;
        };
    };
    errors?: Array<{
        message: string;
    }>;
}
/**
 * Turns one decoded GraphQL response into the map graph. Pure: no `gh`, repository
 * or network, so fixtures can pin labels, outcomes and warnings.
 */
export declare function parseGithubMap(payload: GithubPayload, mapNumber: number, remote: string): MapGraph;
/** The repository, map number and one GraphQL request, as the desktop loader runs them. */
export interface GithubQuery {
    owner: string;
    repo: string;
    mapNumber: number;
}
export declare function graphqlArgs(query: GithubQuery): string[];
