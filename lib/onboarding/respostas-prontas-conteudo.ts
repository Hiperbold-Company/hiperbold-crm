/**
 * AS RESPOSTAS RÁPIDAS PRONTAS DO PRIMEIRO ACESSO, por tipo de negócio e idioma.
 *
 * É CONTEÚDO, não interface: por isso não passa pelo dicionário. Vira resposta rápida da empresa, que o
 * cliente edita como qualquer outra. Os `tipo` são os ids de `PACOTES` (`pacotes-de-funil.ts`).
 *
 * Ao escrever: nenhuma lacuna para preencher ("[seu endereço]") e nenhuma promessa que o negócio talvez
 * não cumpra (prazo, desconto, forma de pagamento). A mensagem tem de poder ser enviada como está.
 */
export interface RespostaDoModelo {
  readonly titulo: string;
  readonly texto: string;
  /** Sem a barra, como o banco guarda. */
  readonly atalho: string;
}

export type IdiomaDoModelo = "pt" | "en" | "es";

const r = (titulo: string, atalho: string, texto: string): RespostaDoModelo => ({ titulo, atalho, texto });

const SAUDACAO = {
  pt: r("Boas-vindas", "oi", "Olá! Que bom falar com você. Me conta: como posso ajudar?"),
  en: r("Welcome", "hi", "Hi! Great to hear from you. How can I help you today?"),
  es: r("Bienvenida", "hola", "¡Hola! Qué gusto hablar contigo. Cuéntame: ¿en qué puedo ayudarte?"),
} as const;

const RETOMAR = {
  pt: r("Retomar a conversa", "retomar", "Oi! Passando para saber se ficou alguma dúvida. Se quiser continuar de onde paramos, é só me responder por aqui."),
  en: r("Pick the conversation back up", "followup", "Hi! Just checking whether you have any questions. If you'd like to continue where we left off, just reply here."),
  es: r("Retomar la conversación", "retomar", "¡Hola! Te escribo para saber si te quedó alguna duda. Si quieres seguir donde lo dejamos, solo respóndeme por aquí."),
} as const;

export const RESPOSTAS_POR_TIPO: Readonly<
  Record<string, Readonly<Record<IdiomaDoModelo, readonly RespostaDoModelo[]>>>
> = {
  clinica: {
    pt: [
      SAUDACAO.pt,
      r("Marcar horário", "agendar", "Claro, vamos marcar! Qual atendimento você procura, e qual dia e período ficam melhores para você?"),
      r("Confirmar presença", "confirmar", "Oi! Estou confirmando o seu horário com a gente. Você consegue vir? Se precisar mudar, me avise por aqui que a gente encontra outro."),
      r("Remarcar", "remarcar", "Sem problema, vamos remarcar. Quais dias e horários ficam bons para você?"),
      r("Perguntar sobre convênio", "convenio", "Você pretende usar convênio ou fazer particular? Se for convênio, me diga qual é, para eu verificar para você."),
      RETOMAR.pt,
    ],
    en: [
      SAUDACAO.en,
      r("Book an appointment", "book", "Sure, let's book it! Which service are you looking for, and what day and time of day work best for you?"),
      r("Confirm attendance", "confirm", "Hi! I'm confirming your appointment with us. Can you make it? If you need to change it, let me know here and we'll find another time."),
      r("Reschedule", "reschedule", "No problem, let's reschedule. Which days and times work for you?"),
      r("Ask about insurance", "insurance", "Will you be using insurance or paying yourself? If you have insurance, tell me which one so I can check for you."),
      RETOMAR.en,
    ],
    es: [
      SAUDACAO.es,
      r("Agendar una cita", "agendar", "¡Claro, vamos a agendar! ¿Qué atención buscas y qué día y horario te quedan mejor?"),
      r("Confirmar asistencia", "confirmar", "¡Hola! Te escribo para confirmar tu cita con nosotros. ¿Puedes venir? Si necesitas cambiarla, avísame por aquí y buscamos otro horario."),
      r("Reagendar", "reagendar", "No hay problema, la reagendamos. ¿Qué días y horarios te quedan bien?"),
      r("Preguntar por el seguro", "seguro", "¿Vas a usar un seguro médico o es particular? Si tienes seguro, dime cuál es para verificarlo."),
      RETOMAR.es,
    ],
  },
  imobiliaria: {
    pt: [
      SAUDACAO.pt,
      r("Entender a busca", "busca", "Para eu separar as melhores opções: é para comprar ou alugar? Em qual região, com quantos quartos e até que valor?"),
      r("Convidar para visitar", "visita", "Quer conhecer o imóvel pessoalmente? Me diga dois dias e horários bons para você e eu verifico a visita."),
      r("Perguntar sobre financiamento", "financiamento", "Você pensa em comprar à vista ou com financiamento? Se for financiar, já tem uma ideia do valor de entrada?"),
      r("Depois da visita", "posvisita", "E aí, o que achou do imóvel? Me conta o que gostou e o que não gostou, que isso me ajuda a achar o ideal para você."),
      RETOMAR.pt,
    ],
    en: [
      SAUDACAO.en,
      r("Understand the search", "search", "So I can pick the best options: are you looking to buy or rent? Which area, how many bedrooms, and up to what price?"),
      r("Invite for a visit", "visit", "Would you like to see the property in person? Tell me two days and times that work for you and I'll check the visit."),
      r("Ask about financing", "financing", "Are you thinking of paying in full or financing? If financing, do you have a down payment in mind?"),
      r("After the visit", "aftervisit", "So, what did you think of the property? Tell me what you liked and what you didn't. It helps me find the right one for you."),
      RETOMAR.en,
    ],
    es: [
      SAUDACAO.es,
      r("Entender la búsqueda", "busqueda", "Para separarte las mejores opciones: ¿es para comprar o alquilar? ¿En qué zona, con cuántas habitaciones y hasta qué precio?"),
      r("Invitar a visitar", "visita", "¿Quieres conocer el inmueble en persona? Dime dos días y horarios que te queden bien y verifico la visita."),
      r("Preguntar por la financiación", "financiacion", "¿Piensas comprar al contado o con financiación? Si vas a financiar, ¿ya tienes una idea del pago inicial?"),
      r("Después de la visita", "posvisita", "¿Qué te pareció el inmueble? Cuéntame qué te gustó y qué no, así me ayudas a encontrar el ideal para ti."),
      RETOMAR.es,
    ],
  },
  servicos: {
    pt: [
      SAUDACAO.pt,
      r("Pedir detalhes do serviço", "detalhes", "Me conta um pouco mais do que você precisa: o que é, onde fica e para quando? Se tiver foto, pode mandar aqui."),
      r("Preparar o orçamento", "orcamento", "Recebi as informações. Vou preparar o orçamento e te mando por aqui assim que estiver pronto."),
      r("Depois do orçamento", "proposta", "Conseguiu ver o orçamento que enviei? Se quiser ajustar alguma coisa, me fala que a gente conversa."),
      r("Agradecer pelo serviço", "obrigado", "Obrigado pela confiança! Ficou tudo como você esperava? Se precisar de qualquer coisa, é só chamar aqui."),
      RETOMAR.pt,
    ],
    en: [
      SAUDACAO.en,
      r("Ask for service details", "details", "Tell me a bit more about what you need: what is it, where is it, and when do you need it? If you have a photo, feel free to send it here."),
      r("Preparing the quote", "quote", "I've got the information. I'll prepare your quote and send it here as soon as it's ready."),
      r("After the quote", "proposal", "Did you get a chance to look at the quote I sent? If you'd like to adjust anything, let me know and we'll talk it over."),
      r("Thank you for the job", "thanks", "Thank you for your trust! Did everything turn out as you expected? If you need anything, just message me here."),
      RETOMAR.en,
    ],
    es: [
      SAUDACAO.es,
      r("Pedir detalles del servicio", "detalles", "Cuéntame un poco más de lo que necesitas: ¿qué es, dónde queda y para cuándo? Si tienes una foto, puedes enviarla por aquí."),
      r("Preparar el presupuesto", "presupuesto", "Recibí la información. Voy a preparar el presupuesto y te lo envío por aquí en cuanto esté listo."),
      r("Después del presupuesto", "propuesta", "¿Pudiste ver el presupuesto que te envié? Si quieres ajustar algo, dime y lo conversamos."),
      r("Agradecer por el servicio", "gracias", "¡Gracias por la confianza! ¿Quedó todo como esperabas? Si necesitas algo, escríbeme por aquí."),
      RETOMAR.es,
    ],
  },
  curso: {
    pt: [
      SAUDACAO.pt,
      r("Entender o objetivo", "objetivo", "Antes de te indicar o melhor caminho: o que você quer alcançar com o curso, e já tem alguma experiência no assunto?"),
      r("Tirar dúvidas antes da matrícula", "duvidas", "Pode perguntar à vontade! O que você ainda quer saber antes de decidir: conteúdo, formato das aulas ou valor?"),
      r("Fazer a matrícula", "matricula", "Que ótimo, vamos fazer a sua matrícula! Me passa o seu nome completo e o seu e-mail que eu te explico o próximo passo."),
      r("Acompanhar o aluno", "aluno", "Oi! Como estão indo as aulas? Se travou em alguma parte, me conta que a gente te ajuda."),
      RETOMAR.pt,
    ],
    en: [
      SAUDACAO.en,
      r("Understand the goal", "goal", "Before I point you to the best option: what do you want to achieve with the course, and do you have any experience with the subject?"),
      r("Questions before enrolling", "questions", "Ask away! What would you still like to know before you decide: content, class format, or price?"),
      r("Enroll", "enroll", "Great, let's get you enrolled! Send me your full name and email and I'll explain the next step."),
      r("Check in with the student", "student", "Hi! How are your classes going? If you're stuck on something, tell me and we'll help."),
      RETOMAR.en,
    ],
    es: [
      SAUDACAO.es,
      r("Entender el objetivo", "objetivo", "Antes de indicarte el mejor camino: ¿qué quieres lograr con el curso y ya tienes alguna experiencia en el tema?"),
      r("Dudas antes de la inscripción", "dudas", "¡Pregunta con confianza! ¿Qué te falta saber antes de decidir: el contenido, el formato de las clases o el precio?"),
      r("Hacer la inscripción", "inscripcion", "¡Qué bien, vamos a hacer tu inscripción! Pásame tu nombre completo y tu correo y te explico el siguiente paso."),
      r("Acompañar al alumno", "alumno", "¡Hola! ¿Cómo van las clases? Si te trabaste en alguna parte, cuéntame y te ayudamos."),
      RETOMAR.es,
    ],
  },
  loja: {
    pt: [
      SAUDACAO.pt,
      r("Ajudar a escolher", "escolher", "Me diz o que você procura, com tamanho, cor ou modelo, que eu vejo o que temos para você."),
      r("Calcular a entrega", "entrega", "Para eu ver a entrega, me passa o seu CEP ou o bairro e a cidade, por favor."),
      r("Fechar o pedido", "pedido", "Vamos fechar o seu pedido? Me confirma os itens, as quantidades e o endereço de entrega."),
      r("Trocas e devoluções", "troca", "Vou te ajudar com isso. Me manda o número do pedido, o que aconteceu e, se puder, uma foto do produto."),
      RETOMAR.pt,
    ],
    en: [
      SAUDACAO.en,
      r("Help choosing", "choose", "Tell me what you're looking for, including size, color, or model, and I'll check what we have for you."),
      r("Check delivery", "delivery", "To check delivery, please send me your ZIP code or your neighborhood and city."),
      r("Close the order", "order", "Shall we finish your order? Please confirm the items, the quantities, and the delivery address."),
      r("Exchanges and returns", "return", "I'll help you with that. Send me the order number, what happened, and a photo of the product if you can."),
      RETOMAR.en,
    ],
    es: [
      SAUDACAO.es,
      r("Ayudar a elegir", "elegir", "Dime qué buscas, con talla, color o modelo, y veo qué tenemos para ti."),
      r("Calcular la entrega", "entrega", "Para ver la entrega, pásame tu código postal o tu barrio y ciudad, por favor."),
      r("Cerrar el pedido", "pedido", "¿Cerramos tu pedido? Confírmame los productos, las cantidades y la dirección de entrega."),
      r("Cambios y devoluciones", "cambio", "Te ayudo con eso. Envíame el número de pedido, qué pasó y, si puedes, una foto del producto."),
      RETOMAR.es,
    ],
  },
  generico: {
    pt: [
      SAUDACAO.pt,
      r("Entender o pedido", "detalhes", "Para eu te ajudar melhor, me conta um pouco mais do que você precisa e para quando."),
      r("Pedir um momento", "momento", "Só um momento, vou verificar isso para você e já te respondo por aqui."),
      r("Pedir os dados", "dados", "Para continuar, me passa o seu nome completo e o seu e-mail, por favor."),
      r("Agradecer", "obrigado", "Obrigado pelo contato! Se precisar de qualquer coisa, é só chamar aqui."),
      RETOMAR.pt,
    ],
    en: [
      SAUDACAO.en,
      r("Understand the request", "details", "So I can help you better, tell me a bit more about what you need and when you need it."),
      r("Ask for a moment", "moment", "Just a moment, I'll check that for you and get back to you here."),
      r("Ask for contact details", "info", "To continue, please send me your full name and email."),
      r("Thank you", "thanks", "Thank you for reaching out! If you need anything, just message us here."),
      RETOMAR.en,
    ],
    es: [
      SAUDACAO.es,
      r("Entender el pedido", "detalles", "Para ayudarte mejor, cuéntame un poco más de lo que necesitas y para cuándo."),
      r("Pedir un momento", "momento", "Un momento, por favor. Lo verifico y te respondo por aquí."),
      r("Pedir los datos", "datos", "Para continuar, pásame tu nombre completo y tu correo, por favor."),
      r("Agradecer", "gracias", "¡Gracias por escribirnos! Si necesitas algo, escríbenos por aquí."),
      RETOMAR.es,
    ],
  },
};
