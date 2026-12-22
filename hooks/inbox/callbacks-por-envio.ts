"use client";
import { useQueryClient, type MutateOptions, type UseMutationResult } from "@tanstack/react-query";
import { useCallback } from "react";

/**
 * Os callbacks passados ao `mutate` pertencem ao observador, e o TanStack Query
 * só executa os da ÚLTIMA chamada quando dois envios se sobrepõem: o primeiro
 * falhava e o texto dele sumia. Aqui cada chamada usa o seu `mutateAsync` e
 * dispara os próprios callbacks. Os do hook continuam no `useMutation`.
 *
 * Diferença do `mutate` nativo: eles rodam mesmo depois que o componente
 * desmontou. Quem toca em estado do pai precisa conferir isso.
 */
export function useCallbacksPorEnvio<TData, TError, TVariables, TContext>(
  mutacao: UseMutationResult<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const client = useQueryClient();
  const { mutateAsync } = mutacao;
  const mutate = useCallback(
    (entrada: TVariables, opcoes?: MutateOptions<TData, TError, TVariables, TContext>) => {
      const contexto = { client, meta: undefined };
      void mutateAsync(entrada).then(
        (dados) => {
          // Sem o retorno do `onMutate`: ele não sai do `mutateAsync`, e nenhum chamador o usa.
          const doInicio = undefined as TContext;
          opcoes?.onSuccess?.(dados, entrada, doInicio, contexto);
          opcoes?.onSettled?.(dados, null, entrada, doInicio, contexto);
        },
        (erro: TError) => {
          opcoes?.onError?.(erro, entrada, undefined, contexto);
          opcoes?.onSettled?.(undefined, erro, entrada, undefined, contexto);
        },
      );
    },
    [client, mutateAsync],
  );
  return { ...mutacao, mutate: mutate as typeof mutacao.mutate } as UseMutationResult<TData, TError, TVariables, TContext>;
}
