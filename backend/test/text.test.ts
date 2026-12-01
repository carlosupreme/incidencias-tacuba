import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanName, plain, readable, similarity } from "../src/text.ts";
import { suggestClients, suggestDescription, suggestReporter } from "../src/whatsapp/suggest.ts";

test("las letras decorativas de WhatsApp vuelven a ser letras normales", () => {
    assert.equal(readable("𝗣𝗮𝗾𝘂𝗲𝘁𝗲 𝗱𝗲 𝘂𝗻𝗶𝗸𝗼 .. 𝗠𝗮𝗹 𝗲𝗺𝗽𝗮𝗰𝗮𝗱𝗼.."), "Paquete de uniko .. Mal empacado..");
    assert.equal(readable("ᴇɴ ʟᴀ ᴇɴᴛʀᴇɢᴀ  ᴅᴇ sᴘᴏʀᴛ ᴄɪᴛʏ"), "en la entrega  de sport city");
    assert.equal(plain("Sábana de Hotel Corazón"), "sabana de hotel corazon");
});

test("el nombre de WhatsApp se limpia de emojis y adornos", () => {
    assert.equal(cleanName("Laura Aguilera ✿(*‿*)"), "Laura Aguilera");
    assert.equal(cleanName("Miguel Angel Chófer"), "Miguel Angel Chófer");
});

test("quién reportó: la firma del mensaje pesa más que el nombre del teléfono", () => {
    assert.equal(suggestReporter(["Cobertor de vertiz llega así a tomboleado \nAtte Paulina"], "Lavandería Institucional"), "Paulina");
    assert.equal(suggestReporter(["Sabana rota de las glorias, att Ismael"], "5219511234567"), "Ismael");
    assert.equal(suggestReporter(["Prendas rotas"], "José Alberto Ruta"), "José Alberto Ruta");
    assert.equal(suggestReporter(["Prendas rotas"], "+52 951 123 4567"), "N/A");
    // "atte" a media frase no es una firma.
    assert.equal(suggestReporter(["Atte al cliente pendiente de ayer"], ""), "N/A");
});

test("la descripción propuesta junta los textos del reporte", () => {
    assert.equal(suggestDescription(["", "𝗣𝗿𝗲𝗻𝗱𝗮𝘀 𝗿𝗼𝘁𝗮𝘀", " Y deshilada "]), "Prendas rotas\nY deshilada");
});

test("clientes mencionados, con o sin el prefijo 'Hotel'", () => {
    const clients = [
        { id: 1, name: "Hotel ABU" },
        { id: 2, name: "Hotel Principal" },
        { id: 3, name: "Marques del Valle" },
        { id: 4, name: "Casa Tía Tere" },
        { id: 5, name: "Puga" },
    ];
    assert.deepEqual(suggestClients("Paquete de abu mal amarrado y todo flojo", clients), [1]);
    assert.deepEqual(suggestClients("Se detecta toalla de principal rota en doblado", clients), [2]);
    assert.deepEqual(suggestClients("𝗠𝗮𝗿𝗾𝘂𝗲́𝘀 𝗱𝗲𝗹 𝘃𝗮𝗹𝗹𝗲 rechazó 3 sábanas, igual que tia tere", clients), [3, 4]);
    // El mismo cliente escrito dos veces en el catálogo se propone una sola vez.
    assert.deepEqual(suggestClients("Facial de abu llega muy sucia", [...clients, { id: 9, name: "ABU" }]), [1]);
    // "Puga" no debe encontrarse dentro de otra palabra.
    assert.deepEqual(suggestClients("Se apugaron las luces", clients), []);
});

test("parecido de textos para detectar duplicados", () => {
    const a = "Toalla de hsn llega rota al hotel, la ruptura es muy notoria";
    assert.ok(similarity(a, "toalla de HSN llega rota al hotel la ruptura es notoria") > 0.8);
    assert.ok(similarity(a, "Manchas en servilletas de becino") < 0.3);
    assert.equal(similarity("ok", "ok"), 0);
});

test("nombres de personas atendidas en lo capturado a mano", async () => {
    const { guessSubjectNames, cleanSubjectName } = await import("../src/subjects.ts");
    assert.deepEqual(guessSubjectNames("Retroalimentación a Edgar y Geovanni"), ["Edgar", "Geovanni"]);
    assert.deepEqual(guessSubjectNames("edgar y yanet"), ["Edgar", "Yanet"]);
    assert.deepEqual(guessSubjectNames("ismael y berenice"), ["Ismael", "Berenice"]);
    assert.deepEqual(guessSubjectNames("Personal de ruta 1"), ["Personal de ruta 1"]);
    assert.deepEqual(guessSubjectNames("Edgar y yanet. Edgar"), ["Edgar", "Yanet"]);
    // Frases, clientes y textos largos no se adivinan.
    assert.deepEqual(guessSubjectNames("se sigue reforzando el predesmanchado"), []);
    assert.deepEqual(guessSubjectNames("Sra Sol da seguimiento"), []);
    assert.deepEqual(guessSubjectNames("Cliente"), []);
    assert.deepEqual(guessSubjectNames("Se retroalimenta al personal tener mas cuidado del manejo de las prendas"), []);
    assert.equal(cleanSubjectName("  edgar  de la cruz "), "Edgar de la Cruz");
    assert.equal(cleanSubjectName("Sra. Sol"), "Sra. Sol");
    assert.equal(cleanSubjectName("JANET"), "Janet");
    assert.deepEqual(guessSubjectNames("Retroalimentación Edgar"), ["Edgar"]);
    assert.deepEqual(guessSubjectNames("equipo empaque Edgar y. Yanet"), ["equipo empaque Edgar", "Yanet"]);
    assert.deepEqual(guessSubjectNames("se retroalimento a Geovanni el acomodo"), []);
    assert.deepEqual(guessSubjectNames("Sra Sol (nocturno)"), ["Sra Sol"]);
    assert.deepEqual(guessSubjectNames("A todo el equipo nocturno"), ["Todo el Equipo Nocturno"]);
    assert.deepEqual(guessSubjectNames("Contactar al Cliente"), []);
    assert.deepEqual(guessSubjectNames("equipo de empaque  especialmente Yanet"), []);
    const { isGroupName } = await import("../src/subjects.ts");
    assert.equal(isGroupName("Personal de ruta"), true);
    assert.equal(isGroupName("Área de Empaque"), true);
    assert.equal(isGroupName("Yanet"), false);
});
