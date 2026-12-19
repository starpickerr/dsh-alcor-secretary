"""Read pre-provider policy documents and preserve existing action identities.

No policy is installed by default. New daily runs use provider decisions only.
"""
import re
from zoneinfo import ZoneInfo
from .window import instant

ASSIGNMENT_ONLY_RULE = (
    '## eLearning 作业入选条件\n'
    '只收录平台列为作业（assignment）、尚未提交且仍在有效截止时间内的事项。遇到延期，以该作业最新有效的截止时间为准。'
    '已交、已过有效截止时间的作业，以及公告、成绩和独立课程文件，均不入选。提交状态或截止时间不明时，不推定为符合条件。\n'
    '每份入选作业单列一张卡。同一作业的发布、催交和延期合在该卡。不同作业分别写。写清课程、作业名、提交状态和截止时间。'
    '若尚未开放，写明何时可以开始。指定了提交入口、必交材料或特殊提交方式时，写出会影响提交的细节。'
)


POLICY_OPTIONS = {
    'announcement': {'include', 'model', 'exclude'},
    'quiz': {'pending', 'model', 'exclude'},
    'file': {'grouped', 'model', 'exclude'},
    'assignment': {'pending', 'model', 'exclude'},
    'grade': {'published', 'model', 'exclude'},
    'course_grade': {'include', 'model', 'exclude'},
}


def validate_policy(policy):
    if not isinstance(policy, dict) or set(policy) - POLICY_OPTIONS.keys():
        raise ValueError('无效的 eLearning 收录设置。')
    if any(not isinstance(value, str) or value not in POLICY_OPTIONS[key] for key, value in policy.items()):
        raise ValueError('无效的 eLearning 收录条件。')


def policy_result(item, policy, now):
    data = item.payload
    kind = data.get('resource_type')
    mode = policy.get(kind, 'model')
    if mode == 'model':
        return None
    decision = {'id': item.id, 'selected': False, 'reason': '按收录设置排除'}
    if mode == 'exclude':
        return decision, ''
    if kind in ('assignment', 'quiz'):
        status = data.get('submission_status')
        if status in ('submitted', 'graded', 'pending_review', 'completed'):
            return {**decision, 'reason': '已完成或已提交的项目不列为待办'}, ''
        if status != 'unsubmitted':
            return None
        try:
            due = instant(data.get('due_at'))
        except (TypeError, ValueError):
            return None
        if due <= instant(now):
            return {**decision, 'reason': '有效截止时间已过'}, ''
        body = str(data.get('body') or '').strip()
        if not body or not data.get('course_id'):
            return None
        deadline = due.astimezone(ZoneInfo('Asia/Shanghai')).strftime('%Y-%m-%d %H:%M')
        summary = f'尚未提交，截止北京时间 {deadline}。'
    elif kind == 'grade':
        if data.get('submission_status') != 'graded':
            return {**decision, 'reason': '单项成绩尚未公布'}, ''
        score, maximum, grade = data.get('score'), data.get('points_possible'), data.get('grade')
        if score is None and (grade is None or not str(grade).strip()):
            return None
        summary = f'已公布成绩：{score}' if score is not None else f'已公布评分：{grade}'
        if score is not None and maximum is not None:
            summary += f' / {maximum}'
        body = summary + '。'
        if data.get('body'):
            body += '\n\n' + str(data['body']).strip()
    else:
        body = str(data.get('body') or '').strip()
        if not body:
            return None
        summary = body.splitlines()[0]
    action = kind in ('assignment', 'quiz')
    return {'id': item.id, 'selected': True, 'reason': '符合 eLearning 收录设置',
            'section': 'action' if action else 'fyi', 'score': 80 if action else 50,
            'information_type': kind, 'category': 'needs_action' if action else 'status_update',
            'summary': summary}, body


def assignment_only_policy(rules):
    """Recognize the saved explicit eLearning rule; edits fall back to model review."""
    return any(rule.enabled and rule.source == 'elearning' and
               rule.text.strip() == ASSIGNMENT_ONLY_RULE for rule in rules)


def legacy_result(item, rules, now, policy):
    data = item.payload
    body = str(data.get('body') or item.snippet).strip()
    if item.source == 'elearning' and data.get('resource_type') in policy:
        return policy_result(item,policy,now)
    if item.source == 'elearning' and assignment_only_policy(rules):
        if data.get('resource_type') != 'assignment' or data.get('submission_status') != 'unsubmitted':
            return {'id': item.id, 'selected': False, 'reason': '不符合 eLearning 作业入选条件'}, ''
        try:
            due = instant(data.get('due_at'))
        except (TypeError, ValueError):
            return {'id': item.id, 'selected': False, 'reason': '截止时间不明确'}, ''
        if due <= instant(now):
            return {'id': item.id, 'selected': False, 'reason': '有效截止时间已过'}, ''
        if not body or not data.get('course_id'):
            return None
        deadline = due.astimezone(ZoneInfo('Asia/Shanghai')).strftime('%Y-%m-%d %H:%M')
        summary = f'尚未提交，截止北京时间 {deadline}。'
        return {'id': item.id, 'selected': True, 'section': 'action', 'reason': '未提交且未过截止时间',
                'score': 80, 'category': 'needs_action', 'information_type': 'assignment',
                'summary': summary}, body
    return None


def legacy_entity(row):
    payload = row.get('payload') or {}
    native = payload.get('entity_id') or (row.get('thread_id') if row['source'] == 'email' else None) or row['source_id']
    if row['source']=='elearning' and payload.get('resource_type') in {'assignment','grade'}:
        native = str(native).replace(':grade:',':assignment:')
    return native


def duplicate_grade_notices(rows, policy):
    if policy.get('grade') != 'published':
        return {}
    grades = {}
    for item, _ in rows:
        data = item.payload
        if item.source == 'elearning' and data.get('resource_type') == 'grade' and data.get('submission_status') == 'graded':
            match = re.fullmatch(r'https://elearning\.fudan\.edu\.cn/courses/(\d+)/grades#assignment_(\d+)', item.url)
            if match:
                grades.setdefault(match.groups(), []).append(item)
    duplicates = {}
    pattern = (r'您的作业 (.+?) 已计分。\s*计分日期[:：]\s*[^\n]+\n\s*'
               r'分数[:：]\s*([0-9.]+) 次，共 ([0-9.]+) 次\s*您可在此处审阅作业[:：]\s*'
               r'https://elearning\.fudan\.edu\.cn/courses/(\d+)/assignments/(\d+)/submissions/\d+\s*')
    footer = ('您收到此电子邮件的原因是您通过 eLearning 参与了课程活动。要更改或关闭消息通知，请访问：'
              '⏎ https://elearning.fudan.edu.cn/profile/communication')
    for item, email in rows:
        if item.source != 'email' or not email or email.sender_email.lower() != 'elearning@fudan.edu.cn':
            continue
        body = str(item.payload.get('body') or '').strip()
        parts = re.split(r'_{5,}', body, maxsplit=1)
        if len(parts) == 2 and ' '.join(parts[1].split()) != footer:
            continue
        match = re.fullmatch(pattern, parts[0].strip())
        if not match or not item.title.startswith('作业已计分:'):
            continue
        targets = grades.get((match[4], match[5]), [])
        if len(targets) != 1:
            continue
        grade = targets[0]
        try:
            same = float(match[2]) == float(grade.payload.get('score')) and float(match[3]) == float(grade.payload.get('points_possible'))
        except (TypeError, ValueError):
            same = False
        if same:
            duplicates[item.id] = ({'id': item.id, 'selected': False,
                                    'reason': '同一单项成绩已在评分卡展示：' + grade.title}, '')
    return duplicates


def legacy_group(card):
    if card['source']=='elearning' and card['payload'].get('resource_type')=='file':
        return '课程文件更新'
