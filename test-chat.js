require("dotenv").config();
const readline = require("readline");
const { handleCustomerMessage } = require("./agent");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const TEST_USER = "local-ig-tester-1";

console.log("=== Above Average Instagram DM Bot — Local Simulator ===");
console.log("Type like a customer in Arabic or English (type 'exit' to quit).\n");

function prompt() {
  rl.question("Customer: ", async (line) => {
    const text = line.trim();
    if (!text || text.toLowerCase() === "exit") {
      rl.close();
      return;
    }
    try {
      const { text: reply, images } = await handleCustomerMessage(TEST_USER, text);
      if (images.length) {
        console.log("\n[Bot sent photos]:");
        images.forEach((u) => console.log("  📷 " + u));
      }
      console.log("\nBot: " + reply + "\n");
    } catch (err) {
      console.error("\nError:", err.message, "\n");
    }
    prompt();
  });
}

prompt();
