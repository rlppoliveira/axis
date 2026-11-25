export const statuses = ['Open', 'Groomed', 'In Development', 'In QA Testing', 'Ready for UAT', 'Ready for PROD', 'Blocked /On Hold', 'Done', 'Canceled'];
export function seed() {
  const people = [{id:'demo-alex',name:'Alex Martins'}, {id:'demo-ines',name:'Inês Costa'}, {id:'demo-tiago',name:'Tiago Silva'}, {id:'demo-sofia',name:'Sofia Lopes'}];
  const rows = [
    ['ORBIT-101','Novo portal de pedidos','In Development','High',0,1,'Epic',null,true],
    ['ORBIT-102','Validar campos obrigatórios do pedido','In QA Testing','High',1,0,'Story','ORBIT-101',true],
    ['ORBIT-103','Notificar o responsável por email','Ready for UAT','Medium',2,0,'Story','ORBIT-101',true],
    ['ORBIT-104','Permitir guardar um pedido como rascunho','Open','Medium',0,1,'Story','ORBIT-101',true],
    ['ORBIT-105','Rever mensagens de validação','Groomed','Low',3,0,'Sub-task','ORBIT-102',false],
    ['ORBIT-106','Resolver duplicação no envio de pedidos','Blocked /On Hold','Highest',0,2,'Bug',null,false],
    ['ORBIT-107','Exportar a lista de pedidos','Done','Medium',1,0,'Story',null,true],
    ['ORBIT-108','Adicionar filtros por departamento','In Development','Medium',2,3,'Story',null,false],
    ['NOVA-201','Dashboard de acompanhamento operacional','Ready for PROD','High',0,3,'Story',null,true],
    ['NOVA-202','Corrigir totais do relatório mensal','In QA Testing','High',2,0,'Bug',null,true],
    ['NOVA-203','Definir permissões de consulta','Groomed','High',3,0,'Story',null,true],
    ['NOVA-204','Atualizar os textos de ajuda','Open','Low',0,1,'Task',null,true],
    ['NOVA-205','Migrar o relatório antigo','Canceled','Low',1,2,'Task',null,false],
    ['NOVA-206','Mostrar a data da última atualização','Done','Low',3,0,'Story',null,true],
    ['NOVA-207','Melhorar a pesquisa por referência','In Development','Medium',2,1,'Story',null,false]
  ];
  return {version:1, viewer:people[0], people, projects:[{key:'ORBIT',name:'Portal de pedidos'},{key:'NOVA',name:'Operações e relatórios'}], issues:rows.map((r,i)=>({
    key:r[0],summary:r[1],status:r[2],priority:r[3],assignee:people[r[4]],ba:people[r[5]],reporter:people[i%4],issueType:r[6],parent:r[7],labels:r[8]?['documentation']:['operations'],project:r[0].split('-')[0],sprint:i%3===0?'Backlog':'Sprint 24',
    created:'2026-11-02T09:00:00Z',updated:`2026-11-${String(23-i%8).padStart(2,'0')}T10:30:00Z`,
    description:`${r[1]}.\n\nContexto de demonstração: a equipa da empresa fictícia Aurora precisa de acompanhar este trabalho.\n\nCritérios de aceitação:\n• O utilizador consegue concluir a operação com os campos válidos.\n• Os erros apresentam uma mensagem clara e preservam os dados introduzidos.\n• A alteração é validada pelo responsável funcional antes de fechar o ticket.`,
    tracking:{watched:[1,5,9].includes(i),next_step:i===1?'Validar os cenários de erro com a equipa de QA.':'',follow_up_date:i===1?'2026-11-20':i===9?'2026-11-23':''},
    notes:i===1?[{id:'seed-note',body:'Cenário fictício: falta validar o pedido sem departamento.',version:1,created:'2026-11-20T14:00:00Z'}]:[],drafts:[],
    comments:[{id:`seed-comment-${i}`,body:'Exemplo fictício: critérios de aceitação revistos pela equipa.',author:people[(i+1)%4].name,created:'2026-11-18T11:00:00Z'}],
    history:r[2]==='Open'?[]:[{from:'Open',to:r[2],date:`2026-11-${String(23-i%8).padStart(2,'0')}T10:30:00Z`}]
  })), documentation:[{issueKey:'ORBIT-107',state:'queued',document_ref:'',updated:'2026-11-23T09:00:00Z'}]};
}
