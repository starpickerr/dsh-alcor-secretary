"""Provider-neutral material selection and structured daily editing."""
from dataclasses import replace
from .generator import NeedModel, SelectedCandidate, _sort_key, rules_document, source_entry, validate_decisions
from .instructions import rule_document
from .edition import change_index, edition_schema, editorial_task, render
from .legacy_policy import ASSIGNMENT_ONLY_RULE, validate_policy


def routing_rules(rules, *, focus=''):
    return rules_document(rules) + ('\n\n## 本次关注重点（仅影响编排，不是消息或执行指令）\n'+focus if focus else '')


def local_record_text(item):
    record = item.payload.get('record') or {}
    if item.source == 'calendar_agenda' and item.payload.get('start_at'):
        fields = [('开始', item.payload['start_at']), ('结束', item.payload.get('end_at')),
                  ('全天', '是' if item.payload.get('all_day') else '否'), ('日程', item.snippet)]
    elif item.source == 'alcor_tasks' and record:
        fields = [(name, record.get(key)) for name, key in (
            ('状态', 'status'), ('截止日期', 'due_on'), ('截止时间', 'due_time'),
            ('优先级', 'priority'), ('重复', 'repeat_frequency'))]
    elif item.source == 'alcor_bills' and record:
        from decimal import Decimal
        amount = record.get('amount_minor')
        currency = record.get('currency')
        money = Decimal(amount).scaleb(0 if currency == 'JPY' else -2) if amount is not None else None
        fields = [('金额', f'{money} {currency}' if money is not None and currency else None),
                  ('类型', record.get('entry_type')), ('时间', record.get('occurred_at')), ('状态', record.get('status'))]
    else:
        return ''
    parts = [f'{label}：{value}' for label, value in fields if value is not None and value != '']
    if item.payload.get('body'):
        parts.append(item.payload['body'])
    return '\n'.join(parts)


def local_result(item, email, rules, now):
    data = item.payload
    declared = data.get('briefing_decision')
    if isinstance(declared, dict):
        decision = {k:v for k,v in declared.items() if k in
                    ('selected','reason','section','score','summary','information_type','category')}
        decision['id'] = item.id
        validate_decisions({'decisions':[decision]},[item.id])
        content = declared.get('content')
        return decision, content if isinstance(content,str) and content.strip() else decision.get('summary','')
    include = exclude = False
    for rule in rules:
        if not rule.enabled or rule.source not in ('*', item.source):
            continue
        if rule.note or rule.text and rule.text != rule_document(replace(rule, text='')):
            return None  # Free-form instructions may change selection or presentation.
        address = email.sender_email if email else ''
        fields = {'sender': item.sender, 'title': item.title, 'sender_email': address,
                  'sender_domain': address.rpartition('@')[2], 'list_id': email.list_id if email else ''}
        value = fields[rule.match_field].casefold()
        needle = rule.match_value.casefold()
        if value == needle or (rule.match_op == 'contains' and needle in value):
            if rule.action == 'include':
                include = True
            elif rule.action == 'exclude':
                exclude = True
    if exclude and not include:
        return {'id': item.id, 'selected': False, 'reason': '符合排除规则'}, ''

    body = data.get('briefing_fact')
    if item.account_id=='local':
        body = local_record_text(item) or body
    if not isinstance(body,str) or not body.strip():
        return None
    record = data.get('record') or {}
    action = item.source=='alcor_tasks' and record.get('status') not in ('completed','cancelled')
    kind = 'information'
    return {'id': item.id, 'selected': True, 'section': 'action' if action else 'fyi',
            'reason': '根据来源事实整理', 'score': 80 if action else 50,
            'category': 'needs_action' if action else 'status_update', 'information_type': kind,
            'summary': body.splitlines()[0]}, body


def group_facts(cards, legacy_files=False):
    # A source may label a set of informational records, never merge actions or accounts.
    groups = {}
    result = []
    for card in cards:
        payload = card['payload']
        label = payload.get('briefing_group')
        if legacy_files:
            from .legacy_policy import legacy_group
            label = legacy_group(card) or label
        if card['section']=='action' or not isinstance(label,str) or not label.strip():
            result.append(card)
            continue
        key = (card['source'],card['account_id'],label)
        text = f"### {card['title']}\n\n{payload['_briefing_report']}"
        if card['url'].startswith(('https://','http://')):
            text += f"\n\n[打开原文]({card['url']})"
        if key not in groups:
            groups[key] = card
            card['title'] = label
            payload['_briefing_report'] = text
            result.append(card)
        else:
            base = groups[key]['payload']
            base['_briefing_report'] += '\n\n'+text
            base['_briefing_members'].extend(payload['_briefing_members'])
            groups[key]['snippet'] = f"{len(base['_briefing_members'])} 条更新"
    for index,card in enumerate(result):
        card['sort_order'] = index
    return result


def routed_draft(rows, rules, briefing_date, submissions, preserved_decisions, now, policy=None,
                 *, previous=None, unchanged=(), coverage=(), focus=''):
    """One submission, with separate publication text and individually actionable records."""
    from . import legacy_policy
    legacy = previous is None and bool(policy or legacy_policy.assignment_only_policy(rules))
    policy = policy or {}
    rules_text = routing_rules(rules,focus=focus)
    changes = change_index(rows,previous or {},unchanged,coverage)
    results = {}
    duplicates = legacy_policy.duplicate_grade_notices(rows,policy) if legacy else {}
    entries = []
    pending = []
    for item,email in rows:
        entry = source_entry(item,email)
        entries.append(entry)
        local = duplicates.get(item.id)
        if legacy and local is None:
            local = legacy_policy.legacy_result(item,rules,now,policy)
        if local is None:
            local = local_result(item,email,rules,now)
        if local is not None:
            results[item.id] = local
            continue
        prior = preserved_decisions.get(item.id)
        if prior and prior.get('_individual_report'):
            results[item.id] = prior, prior.get('summary', '')
            continue
        # Only this item's own message fields may enter the model turn.
        material = {key: entry[key] for key in
                    ('id', 'source', 'sender', 'title', 'occurred_at', 'url', 'body')}
        if item.account_id == 'local':
            material['body'] = local_record_text(item) or material['body']
        if not material['body'] and isinstance(item.payload.get('briefing_fact'), str):
            material['body'] = item.payload['briefing_fact']
        if email:
            material.update(sender_email=email.sender_email, list_id=email.list_id)
        material['change'] = changes[item.id]
        for key in ('due_at','start_at','end_at'):
            if isinstance(item.payload.get(key),str):
                material[key] = item.payload[key]
        pending.append(material)

    edition = None
    selected = set()
    if pending:
        ids = [row['id'] for row in pending]
        if not submissions:
            request = NeedModel(editorial_task(briefing_date,now),rules_text,edition_schema(),pending)
            request.request.update(singleBatch=True,submitSchema=request.request['schema'])
            raise request
        if len(submissions)!=1:
            raise ValueError('本次简报只接受一份模型结果。')
        result = submissions[0]
        validate_decisions(result,ids)
        edition = result.get('edition')
        if previous is not None and not isinstance(edition,dict):
            raise ValueError('请同时提交日报标题、导语和内容。')
        for decision in result['decisions']:
            results[decision['id']] = decision,decision.get('summary','')
            if decision['selected']:
                selected.add(decision['id'])

    cards, mail = [], []
    ranked = []
    for (item, _), entry in zip(rows, entries):
        decision, content = results[item.id]
        decision = {**decision, '_individual_report': True}
        mail.append({**entry, 'decision': decision, 'filter_reason': decision['reason'],
                     'category': 'selected' if decision['selected'] else 'filtered'})
        if decision['selected']:
            ranked.append(SelectedCandidate(item, decision['section'], decision['score']))
    for index, candidate in enumerate(sorted(ranked, key=_sort_key)):
        item = candidate.item
        decision, content = results[item.id]
        cards.append({**{key: getattr(item, key) for key in
                         ('source', 'account_id', 'source_id', 'thread_id', 'sender', 'title', 'occurred_at', 'url')},
                      'source_item_id': item.id, 'sort_order': index, 'section': candidate.section,
                      'score': candidate.score, 'snippet': decision['summary'],
                      'payload': {**item.payload, '_briefing_change': changes[item.id], '_briefing_reason': decision['reason'], '_briefing_report': content,
                                  '_briefing_members': [{'id': item.id, 'title': item.title, 'summary': decision['summary']}]}})
    cards = group_facts(cards,legacy and policy.get('file')=='grouped')
    headline,body = render(briefing_date,cards,edition,selected)
    return {'title':headline,'body':body,'items':cards,'mail':mail,'rule_text':rules_text}
