// MCP tools: look up, add, change and complete deadlines in the user's own ledger,
// and look up (read-only) plain schedule items (일정).
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {deadlineStore, UserError} from './deadlines.js';
import {eventStore} from './events.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

const fieldShape = {
  client: z.string().max(500).optional().describe('고객(의뢰인). 예: 삼성SDI, 한화솔루션, 한국전력, 현대제철'),
  task: z.string().max(500).optional().describe('업무 단계. 예: 선행, 출원 (초안), 수정, 출원, OA대응, EESR 대응, 문의답변, 인커밍 OA대응'),
  assignee: z.string().max(500).optional().describe('담당자'),
  memo: z.string().max(500).optional().describe('메모'),
  reportDue: date.optional().describe('보고기한 YYYY-MM-DD (지우려면 null)'),
  submitDue: date.optional().describe('제출기한 YYYY-MM-DD (지우려면 null)'),
  extendedDue: date.optional().describe('연장 만료일 YYYY-MM-DD (지우려면 null)'),
  extendable: z.boolean().optional().describe('기간 연장 가능 여부'),
};

const RULES = `「특허 기한 관리」 장부입니다. 한 줄 = 사건 관리번호 + 업무 단계 하나이며, 같은 관리번호라도 업무 단계가 다르면 별개 줄입니다.
날짜는 모두 한국시간 기준 YYYY-MM-DD입니다. 연도 없는 날짜는 오늘 이후 가장 가까운 날짜로 해석하되, 모호하면 사용자에게 먼저 묻고 추측해서 쓰지 마세요.
관리번호 접두어 관행: CIP=삼성SDI, HHP=한화솔루션, KEP=한국전력. '/KR'로 끝나면 인커밍 건입니다.
수정·완료 처리 전에 list_deadlines로 정확한 id를 확인하고, 같은 관리번호의 진행 중 줄이 여럿이면 어느 업무 단계인지 사용자에게 확인하세요.
기한이 아닌 일정(미팅·상담·송년회 등)은 별도 목록이며 list_events로 조회만 할 수 있습니다. 특정 날짜·기간에 무엇이 있는지 묻거나 이름으로 찾을 때는 list_deadlines와 list_events를 함께 확인하세요.`;

function result(obj) {
  return {content: [{type: 'text', text: JSON.stringify(obj, null, 2)}]};
}

async function run(fn) {
  try {
    return result(await fn());
  } catch (e) {
    if (e instanceof UserError) return {isError: true, content: [{type: 'text', text: e.message}]};
    console.error(e);
    return {isError: true, content: [{type: 'text', text: '서버 오류로 처리하지 못했습니다. 잠시 후 다시 시도하세요.'}]};
  }
}

export function buildMcpServer(db, uid) {
  const store = deadlineStore(db, uid);
  const evStore = eventStore(db, uid);
  const server = new McpServer({name: 'patent-deadline', version: '1.1.0'}, {instructions: RULES});

  server.registerTool('list_deadlines', {
    title: '기한 목록 조회',
    description: '특허 기한 장부를 조회합니다. 기본은 진행 중 기한을 가까운 기한 순으로 돌려줍니다. '
      + '각 줄의 next는 아직 끝나지 않은 가장 가까운 기한과 D-day입니다. ' + RULES,
    inputSchema: {
      status: z.enum(['open', 'done', 'all']).optional().describe('open=진행 중(기본), done=완료, all=전체'),
      query: z.string().optional().describe('관리번호·고객·업무·메모·담당자에서 찾을 글자'),
      client: z.string().optional().describe('고객 이름 일부'),
      within_days: z.number().int().min(0).max(3650).optional().describe('오늘부터 N일 안에 기한이 오는 진행 중 건만 (지난 기한 포함)'),
      include_archived: z.boolean().optional().describe('보관한 줄도 포함'),
      limit: z.number().int().min(1).max(500).optional().describe('최대 개수 (기본 100)'),
    },
    annotations: {readOnlyHint: true, openWorldHint: false},
  }, a => run(() => store.list({
    status: a.status, query: a.query, client: a.client, withinDays: a.within_days,
    includeArchived: a.include_archived, limit: a.limit,
  })));

  server.registerTool('get_deadline', {
    title: '기한 한 건 조회',
    description: 'id로 기한 한 건을 자세히 봅니다.',
    inputSchema: {id: z.string().describe('list_deadlines가 돌려준 id')},
    annotations: {readOnlyHint: true, openWorldHint: false},
  }, a => run(() => store.get(a.id)));

  server.registerTool('list_events', {
    title: '일정 조회·검색',
    description: '기한이 아닌 일정(미팅·상담·송년회 등)을 조회하거나 검색합니다. 기본은 오늘 이후 일정을 가까운 순으로 돌려줍니다. '
      + 'when=past면 지난 일정을 최근 순으로, all이면 전체를 날짜 순으로 돌려줍니다. from/to를 주면 그 기간만 보고, 이때 when을 안 주면 all로 봅니다. '
      + '각 일정의 dday·daysLeft는 오늘 기준입니다. 일정 추가·수정·삭제는 앱에서 하세요.',
    inputSchema: {
      query: z.string().optional().describe('일정 제목·메모에서 찾을 글자'),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('이 날짜부터 (YYYY-MM-DD, 포함)'),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('이 날짜까지 (YYYY-MM-DD, 포함)'),
      when: z.enum(['upcoming', 'past', 'all']).optional().describe('upcoming=오늘 이후(기본), past=지난 일정, all=전체'),
      limit: z.number().int().min(1).max(500).optional().describe('최대 개수 (기본 100)'),
    },
    annotations: {readOnlyHint: true, openWorldHint: false},
  }, a => run(() => evStore.list({query: a.query, from: a.from, to: a.to, when: a.when, limit: a.limit})));

  server.registerTool('get_event', {
    title: '일정 한 건 조회',
    description: 'id로 일정 한 건을 자세히 봅니다.',
    inputSchema: {id: z.string().describe('list_events가 돌려준 id')},
    annotations: {readOnlyHint: true, openWorldHint: false},
  }, a => run(() => evStore.get(a.id)));

  server.registerTool('add_deadline', {
    title: '기한 등록',
    description: '새 기한 줄을 등록합니다. 같은 관리번호·같은 업무 단계의 진행 중 줄이 이미 있으면 거절하니, 그때는 update_deadline을 쓰세요. ' + RULES,
    inputSchema: {
      caseNo: z.string().min(1).max(500).describe('사건 관리번호. 예: CIP261900, HHP25013/KR'),
      ...fieldShape,
      allow_duplicate: z.boolean().optional().describe('같은 관리번호·업무 단계의 진행 중 줄이 있어도 별도 줄로 추가 (기본 false)'),
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  }, ({allow_duplicate, ...data}) => run(async () => ({added: await store.add(data, {allowDuplicate: !!allow_duplicate})})));

  server.registerTool('update_deadline', {
    title: '기한 수정',
    description: '기존 기한 줄의 필드를 고칩니다. 넣은 필드만 바뀌고, 날짜를 지우려면 null을 넣습니다. '
      + '완료 처리는 complete_deadline을 쓰세요. ' + RULES,
    inputSchema: {
      id: z.string().describe('list_deadlines가 돌려준 id'),
      caseNo: z.string().min(1).max(500).optional().describe('관리번호를 바꿀 때만'),
      ...fieldShape,
    },
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false},
  }, ({id, ...data}) => run(async () => ({updated: await store.update(id, data)})));

  server.registerTool('complete_deadline', {
    title: '완료 처리',
    description: '기한 줄의 단계를 완료(또는 완료 취소)로 표시합니다. '
      + 'step: report=보고 완료, submit=제출 완료, report_draft=보고문서 작성 완료, submit_draft=제출문서 작성 완료. '
      + '제출 완료(또는 제출기한이 없는 줄의 보고 완료)이면 줄 전체가 완료로 넘어갑니다. undo=true면 그 표시를 취소합니다. '
      + '사용자가 어느 단계인지 말하지 않았고 애매하면 먼저 물어보세요.',
    inputSchema: {
      id: z.string().describe('list_deadlines가 돌려준 id'),
      step: z.enum(['report', 'submit', 'report_draft', 'submit_draft']),
      undo: z.boolean().optional().describe('완료 표시 취소 (기본 false)'),
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  }, a => run(async () => ({completed: await store.complete(a.id, a.step, !!a.undo)})));

  return server;
}
