// Calculates which raw resources a product costs, and what these resources are worth.
//
// 1. rankRecipes()          ranks all recipes of every material by the resource value of one unit.
// 2. calculateProduction()  balances a whole production chain: every material that is consumed has
//                           to be crafted, extracted or be the byproduct of another step.
// 3. buildCraftingTree()    splits such a production chain into single crafting steps for the frontend.
//
// Power is handled like any other material: machines and extractors consume "MJ of Power", which is
// "crafted" with the selected energy source.
//
// All functions get their options as settings object:
// {
//     unlockedTiers, energySourceIndex, considerPowerCost,
//     considerByproducts,  // true: byproducts can be used everywhere and be crafted on purpose
//                          // false: byproducts are only fed back into the supply chain of their own recipe
//     resourceValues       // [{ materialIndex, value }]
// }

const powerMaterialIndex = 0; // "MJ of Power"
const calculationTolerance = 1e-9;
const maxBalancingAttempts = 30;
const initialPowerValue = 1e6; // per megajoule, only has to be higher than every realistic value

// ---------------------------------------------------------------------------------------------
// Steps: common format for crafting recipes, energy sources and resource extraction
// { recipeIndex, inputs: [{ materialIndex, quantity }], outputs: [{ materialIndex, quantity }], nodeUsage }
// nodeUsage: only for resources, how much of a node is used up compared to the most productive machine (1)
// ---------------------------------------------------------------------------------------------

function toQuantities(materialIndeces, quantities) {
    return materialIndeces.map((materialIndex, i) => ({ materialIndex: materialIndex, quantity: quantities[i] }));
}

function getQuantityOf(quantities, materialIndex) {
    var entry = quantities.find(element => element.materialIndex === materialIndex);
    return entry ? entry.quantity : 0;
}

function calculatePowerUsagePerRecipe(recipe) {
    // megawatt * seconds = megajoule per craft
    return machines[recipe.machine].powerConsumption_mw * recipe.craftingTime_s;
}

function createStep(recipeIndex, inputs, outputs, megaJoule, settings) {
    if (settings.considerPowerCost && megaJoule > 0) {
        inputs.push({ materialIndex: powerMaterialIndex, quantity: megaJoule });
    }
    return { recipeIndex: recipeIndex, inputs: inputs, outputs: outputs, nodeUsage: 1 };
}

function createRecipeStep(recipeIndex, settings) {
    var recipe = recipes[recipeIndex];
    return createStep(recipeIndex, toQuantities(recipe.input, recipe.inputQuantity),
        toQuantities(recipe.output, recipe.outputQuantity), calculatePowerUsagePerRecipe(recipe), settings);
}

// Resources without any extraction recipe are gathered by hand
function createGatheringStep(materialIndex, settings) {
    return createStep(-1, [], [{ materialIndex: materialIndex, quantity: 1 }], 0, settings);
}

function isExtractionRecipeFor(materialIndex, recipe) {
    return recipe.input.length === 0 && recipe.output[0] === materialIndex;
}

function createEnergyStep(settings) {
    var source = energySources[settings.energySourceIndex];
    return createStep(-1, toQuantities(source.input, source.inputQuantity),
        toQuantities(source.output, source.outputQuantity), 0, settings);
}

// All unlocked recipes that can be used to craft the material
function getRecipeStepsFor(materialIndex, settings) {
    var steps = [];
    for (let i = 0; i < recipes.length; i++) {
        var useAllOutputs = recipes[i].secondaryOutputAllowed && settings.considerByproducts;
        var usableOutputs = useAllOutputs ? recipes[i].output : [recipes[i].output[0]];
        if (recipes[i].tier <= settings.unlockedTiers && usableOutputs.includes(materialIndex)) {
            steps.push(createRecipeStep(i, settings));
        }
    }
    return steps;
}

// All unlocked ways to extract a resource. Other recipes (e.g. unpackaging) don't create new resources
function getExtractionStepsFor(materialIndex, settings) {
    if (!recipes.some(recipe => isExtractionRecipeFor(materialIndex, recipe))) {
        return [createGatheringStep(materialIndex, settings)];
    }
    var productivity = recipe => recipe.outputQuantity[0] / recipe.craftingTime_s;
    var unlocked = recipes.filter(recipe => isExtractionRecipeFor(materialIndex, recipe) && recipe.tier <= settings.unlockedTiers);
    return unlocked.map(recipe => {
        var highestProductivity = Math.max(...unlocked.filter(other => other.nodeType === recipe.nodeType).map(productivity));
        var step = createRecipeStep(recipes.indexOf(recipe), settings);
        // Half the resources from the same node make each of them twice as valuable
        step.nodeUsage = highestProductivity / productivity(recipe);
        return step;
    });
}

// All ways to get a material, for every material that could be needed for the wanted one
function collectCandidates(wantedMaterialIndex, settings) {
    var candidates = new Map();
    var open = [wantedMaterialIndex];
    while (open.length > 0) {
        var materialIndex = open.pop();
        if (candidates.has(materialIndex)) {
            continue;
        }
        var steps;
        if (materialIndex === powerMaterialIndex) {
            steps = [createEnergyStep(settings)];
        }
        else if (materials[materialIndex].isResource) {
            steps = getExtractionStepsFor(materialIndex, settings);
        }
        else {
            steps = getRecipeStepsFor(materialIndex, settings);
        }
        candidates.set(materialIndex, steps);
        steps.forEach(step => step.inputs.forEach(input => open.push(input.materialIndex)));
    }
    return candidates;
}

// ---------------------------------------------------------------------------------------------
// Production chain. A plan is a Map: materialIndex -> step used to get this material
// ---------------------------------------------------------------------------------------------

function collectSupplyChain(plan, startMaterialIndeces) {
    var supplyChain = new Set();
    var open = startMaterialIndeces.slice();
    while (open.length > 0) {
        var materialIndex = open.pop();
        if (!supplyChain.has(materialIndex)) {
            supplyChain.add(materialIndex);
            if (plan.has(materialIndex)) {
                plan.get(materialIndex).inputs.forEach(input => open.push(input.materialIndex));
            }
        }
    }
    return supplyChain;
}

function collectSupplyChainOfStep(plan, step) {
    return collectSupplyChain(plan, step.inputs.map(input => input.materialIndex));
}

// Solves the linear equations matrix * x = vector, returns null if there is no clear solution
function solveLinearEquations(matrix, vector) {
    var size = vector.length;
    var rows = matrix.map((row, i) => Float64Array.from([...row, vector[i]]));
    for (let column = 0; column < size; column++) {
        var pivot = column;
        for (let i = column + 1; i < size; i++) {
            if (Math.abs(rows[i][column]) > Math.abs(rows[pivot][column])) {
                pivot = i;
            }
        }
        if (Math.abs(rows[pivot][column]) < calculationTolerance) {
            return null;
        }
        [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
        for (let i = column + 1; i < size; i++) {
            var factor = rows[i][column] / rows[column][column];
            if (factor !== 0) {
                for (let j = column; j <= size; j++) {
                    rows[i][j] -= factor * rows[column][j];
                }
            }
        }
    }
    var solution = new Array(size).fill(0);
    for (let i = size - 1; i >= 0; i--) {
        var rest = rows[i][size];
        for (let j = i + 1; j < size; j++) {
            rest -= rows[i][j] * solution[j];
        }
        solution[i] = rest / rows[i][i];
    }
    return solution;
}

// Balances the production of one unit of the wanted material.
// Returns null if this isn't possible, e.g. if a loop consumes everything it produces (packaging <-> unpackaging).
// Returns else a Map: materialIndex -> quantity made by its own step
function calculateProduction(wantedMaterialIndex, plan, settings) {
    var chain = [...collectSupplyChain(plan, [wantedMaterialIndex])];
    if (chain.some(materialIndex => !plan.has(materialIndex))) {
        return null;
    }
    var position = new Map(chain.map((materialIndex, i) => [materialIndex, i]));
    // consumption[i][j] and byproducts[i][j]: quantity of material i per produced unit of material j
    var consumption = chain.map(() => new Array(chain.length).fill(0));
    var byproducts = chain.map(() => new Array(chain.length).fill(0));
    chain.forEach((materialIndex, j) => {
        var step = plan.get(materialIndex);
        var outputQuantity = getQuantityOf(step.outputs, materialIndex);
        step.inputs.forEach(input => {
            consumption[position.get(input.materialIndex)][j] += input.quantity / outputQuantity;
        });
        if (step.outputs.length > 1) {
            var usableFor = settings.considerByproducts ? position : collectSupplyChainOfStep(plan, step);
            step.outputs.forEach(output => {
                if (output.materialIndex !== materialIndex && usableFor.has(output.materialIndex)) {
                    byproducts[position.get(output.materialIndex)][j] += output.quantity / outputQuantity;
                }
            });
        }
    });
    var wanted = chain.map(materialIndex => materialIndex === wantedMaterialIndex ? 1 : 0);
    // Usually everything has to be produced. But nuclear recipes can already deliver all the power as byproduct,
    // then the solution is only found without the energy source.
    return balanceProduction(chain, wanted, consumption, byproducts, chain.map(() => true))
        || balanceProduction(chain, wanted, consumption, byproducts, chain.map(materialIndex => materialIndex !== powerMaterialIndex));
}

// Solves: produced + byproducts = consumption + wanted
// Materials with more byproducts than needed aren't produced at all and their excess is thrown away.
// Which ones these are is found out step by step, beginning with the given guess (isProduced).
function balanceProduction(chain, wanted, consumption, byproducts, isProduced) {
    for (let attempt = 0; attempt < maxBalancingAttempts; attempt++) {
        var active = chain.map((_, i) => i).filter(i => isProduced[i]);
        var solution = solveLinearEquations(
            active.map(i => active.map(j => (i === j ? 1 : 0) + byproducts[i][j] - consumption[i][j])),
            active.map(i => wanted[i]));
        if (!solution) {
            return null;
        }
        var produced = new Array(chain.length).fill(0);
        active.forEach((i, k) => { produced[i] = solution[k]; });
        var sumFor = (matrix, i) => matrix[i].reduce((sum, quantity, j) => sum + quantity * produced[j], 0);
        var demand = chain.map((_, i) => wanted[i] + sumFor(consumption, i));
        var supply = chain.map((_, i) => sumFor(byproducts, i));
        //
        var changed = false;
        // Changing everything at once is fast, but can alternate forever. Then only change one after another.
        var changeOnlyOne = attempt >= maxBalancingAttempts / 3;
        for (let i = 0; i < chain.length && !(changed && changeOnlyOne); i++) {
            var tolerance = calculationTolerance * (1 + Math.abs(demand[i]));
            if (isProduced[i] ? produced[i] < -tolerance : demand[i] - supply[i] > tolerance) {
                isProduced[i] = !isProduced[i];
                changed = true;
            }
        }
        if (!changed) {
            return new Map(chain.map((materialIndex, i) => [materialIndex, Math.max(produced[i], 0)]));
        }
    }
    return null;
}

// Resources per unit of the wanted material
function getResourceCosts(production) {
    var costs = [];
    production.forEach((quantity, materialIndex) => {
        if (materials[materialIndex].isResource && materialIndex !== powerMaterialIndex && quantity > 0) {
            costs.push({ materialIndex: materialIndex, quantity: quantity });
        }
    });
    return costs;
}

function getValueOfResource(materialIndex, settings) {
    var entry = settings.resourceValues.find(element => element.materialIndex === materialIndex);
    return entry ? entry.value : 0;
}

function getValueOfProduction(production, plan, settings) {
    return getResourceCosts(production).reduce((sum, cost) => sum
        + cost.quantity * getValueOfResource(cost.materialIndex, settings) * plan.get(cost.materialIndex).nodeUsage, 0);
}

// ---------------------------------------------------------------------------------------------
// Recipe ranking
// ---------------------------------------------------------------------------------------------

function isCheaper(value, otherValue) {
    return value < otherValue && (otherValue === Infinity || otherValue - value > calculationTolerance * otherValue);
}

// Cheapest step for every material without considering byproducts.
// Starts with the resources and only replaces a step by a cheaper one, so no material is made only of itself.
// Extracting fuel for the energy source already needs power, therefore power starts with a (way too high) value.
function findCheapestPlanWithoutByproducts(candidates, settings) {
    var plan = new Map();
    var values = new Map();
    if (candidates.has(powerMaterialIndex)) {
        plan.set(powerMaterialIndex, candidates.get(powerMaterialIndex)[0]);
        values.set(powerMaterialIndex, initialPowerValue);
    }
    var valueOf = materialIndex => values.has(materialIndex) ? values.get(materialIndex) : Infinity;
    var changed = true;
    for (let round = 0; changed && round < 1000; round++) {
        changed = false;
        candidates.forEach((steps, materialIndex) => {
            var resourceValue = materials[materialIndex].isResource ? getValueOfResource(materialIndex, settings) : 0;
            steps.forEach(step => {
                var inputValue = step.inputs.reduce((sum, input) => sum + input.quantity * valueOf(input.materialIndex), 0);
                var value = resourceValue * step.nodeUsage + inputValue / getQuantityOf(step.outputs, materialIndex);
                if (isCheaper(value, valueOf(materialIndex))) {
                    values.set(materialIndex, value);
                    plan.set(materialIndex, step);
                    changed = true;
                }
            });
        });
    }
    return plan;
}

function rankSteps(materialIndex, steps, plan, settings) {
    var ranking = steps.map(step => {
        var planWithStep = new Map(plan).set(materialIndex, step);
        var production = calculateProduction(materialIndex, planWithStep, settings);
        return {
            recipeIndex: step.recipeIndex,
            step: step,
            // Infinity: not possible with the unlocked recipes
            valueCost: production ? getValueOfProduction(production, planWithStep, settings) : Infinity
        };
    });
    return ranking.sort((a, b) => a.valueCost === b.valueCost ? 0 : a.valueCost - b.valueCost);
}

// Returns {
//     plan:     cheapest step for every material
//     rankings: Map materialIndex -> [{ recipeIndex, step, valueCost }], cheapest recipe first
// }
function rankRecipes(wantedMaterialIndex, settings) {
    var candidates = collectCandidates(wantedMaterialIndex, settings);
    var plan = findCheapestPlanWithoutByproducts(candidates, settings);
    var rankings = new Map();
    // Usable byproducts can make another recipe the cheapest one, which can influence the other materials again
    var changed = true;
    for (let round = 0; changed && round < 20; round++) {
        changed = false;
        candidates.forEach((steps, materialIndex) => {
            if (materialIndex === powerMaterialIndex) {
                return;
            }
            var ranking = rankSteps(materialIndex, steps, plan, settings);
            rankings.set(materialIndex, ranking);
            var current = ranking.find(entry => entry.step === plan.get(materialIndex));
            if (ranking.length > 0 && isCheaper(ranking[0].valueCost, current ? current.valueCost : Infinity)) {
                plan.set(materialIndex, ranking[0].step);
                changed = true;
            }
        });
    }
    return { plan: plan, rankings: rankings };
}

// ---------------------------------------------------------------------------------------------
// Crafting tree
// ---------------------------------------------------------------------------------------------

const noConsumer = -1; // the wanted material itself isn't consumed by a crafting step

// Which share (0 to 1) of an input is covered by byproducts: Map materialIndex -> Map consumer -> share
// A consumer is the materialIndex of the step that needs the input.
function getByproductShares(wantedMaterialIndex, plan, production, settings) {
    var demands = new Map([[wantedMaterialIndex, new Map([[noConsumer, 1]])]]);
    var byproducts = [];
    production.forEach((quantity, materialIndex) => {
        var step = plan.get(materialIndex);
        var crafts = quantity / getQuantityOf(step.outputs, materialIndex);
        step.inputs.forEach(input => {
            if (!demands.has(input.materialIndex)) {
                demands.set(input.materialIndex, new Map());
            }
            demands.get(input.materialIndex).set(materialIndex, input.quantity * crafts);
        });
        if (step.outputs.length > 1) {
            var supplyChain = collectSupplyChainOfStep(plan, step);
            step.outputs.filter(output => output.materialIndex !== materialIndex).forEach(output => {
                if (settings.considerByproducts || supplyChain.has(output.materialIndex)) {
                    byproducts.push({
                        materialIndex: output.materialIndex, quantity: output.quantity * crafts,
                        isConsumer: consumer => settings.considerByproducts || consumer === materialIndex || supplyChain.has(consumer)
                    });
                }
            });
        }
    });
    var uncovered = new Map([...demands].map(([materialIndex, consumers]) => [materialIndex, new Map(consumers)]));
    var cover = (byproduct, isConsumer) => {
        var consumers = uncovered.get(byproduct.materialIndex) || new Map();
        var total = 0;
        consumers.forEach((quantity, consumer) => { total += isConsumer(consumer) ? quantity : 0; });
        if (total > 0) {
            var share = Math.min(byproduct.quantity / total, 1);
            consumers.forEach((quantity, consumer) => {
                if (isConsumer(consumer)) {
                    consumers.set(consumer, quantity * (1 - share));
                }
            });
            byproduct.quantity -= share * total;
        }
    };
    // First the supply chain of the recipe itself, only what is left there can be used by other steps
    byproducts.forEach(byproduct => cover(byproduct, byproduct.isConsumer));
    byproducts.forEach(byproduct => cover(byproduct, () => true));
    return new Map([...demands].map(([materialIndex, consumers]) => [materialIndex, new Map([...consumers].map(
        ([consumer, quantity]) => [consumer, quantity > 0 ? 1 - uncovered.get(materialIndex).get(consumer) / quantity : 0]))]));
}

// Splits the production of the wanted material into a tree of crafting steps:
// {
//     materialIndex, recipeIndex, craftsPerMinute,
//     isPossible,    // false: this step is part of a loop that consumes everything it produces
//     inputs: [{ materialIndex, quantity, byproductQuantity, isLoop }],
//     children: []   // crafting steps of the inputs, longest production chain first
// }
// An input with isLoop is taken from a previous step of the same branch, which crafts accordingly more.
// The tree only shows the steps for the wanted material and not the ones for the needed power.
function buildCraftingTree(wantedMaterialIndex, quantity, planWithPower, settings) {
    var plan = new Map([...planWithPower].map(([materialIndex, step]) =>
        [materialIndex, { ...step, inputs: step.inputs.filter(input => input.materialIndex !== powerMaterialIndex) }]));
    var production = calculateProduction(wantedMaterialIndex, plan, settings);
    var byproductShares = production ? getByproductShares(wantedMaterialIndex, plan, production, settings) : new Map();
    var shareToCraft = (materialIndex, consumer) =>
        byproductShares.has(materialIndex) ? 1 - (byproductShares.get(materialIndex).get(consumer) || 0) : 1;

    var isGatheredByHand = materialIndex =>
        materials[materialIndex].isResource && plan.has(materialIndex) && plan.get(materialIndex).recipeIndex < 0;

    // Crafting steps for one unit, and what they take from the previous steps (loopDemand)
    function buildNode(materialIndex, previousMaterials) {
        var step = plan.get(materialIndex);
        var node = {
            materialIndex: materialIndex, recipeIndex: step ? step.recipeIndex : -1,
            craftsPerMinute: 0, isPossible: !!step, inputs: [], children: []
        };
        var loopDemand = new Map();
        if (!step) {
            return { node: node, loopDemand: loopDemand };
        }
        var addLoopDemand = (index, amount) => loopDemand.set(index, (loopDemand.get(index) || 0) + amount);
        var branch = [...previousMaterials, materialIndex];
        node.craftsPerMinute = 1 / getQuantityOf(step.outputs, materialIndex);
        step.inputs.forEach(input => {
            var inputQuantity = input.quantity * node.craftsPerMinute;
            var quantityToCraft = inputQuantity * shareToCraft(input.materialIndex, materialIndex);
            var isLoop = branch.includes(input.materialIndex);
            node.inputs.push({
                materialIndex: input.materialIndex, quantity: inputQuantity,
                byproductQuantity: inputQuantity - quantityToCraft, isLoop: isLoop
            });
            if (isLoop) {
                addLoopDemand(input.materialIndex, quantityToCraft);
            }
            else if (!isGatheredByHand(input.materialIndex) && quantityToCraft > calculationTolerance * inputQuantity) {
                var child = buildNode(input.materialIndex, branch);
                scaleNode(child.node, quantityToCraft);
                node.children.push(child.node);
                child.loopDemand.forEach((amount, index) => addLoopDemand(index, amount * quantityToCraft));
            }
        });
        // This step also has to craft what its own supply chain consumes
        var ownDemand = loopDemand.get(materialIndex) || 0;
        loopDemand.delete(materialIndex);
        if (ownDemand < 1 - calculationTolerance) {
            var factor = 1 / (1 - ownDemand);
            scaleNode(node, factor);
            loopDemand.forEach((amount, index) => loopDemand.set(index, amount * factor));
        }
        else {
            node.isPossible = false;
        }
        return { node: node, loopDemand: loopDemand };
    }

    function scaleNode(node, factor) {
        node.craftsPerMinute *= factor;
        node.inputs.forEach(input => {
            input.quantity *= factor;
            input.byproductQuantity *= factor;
        });
        node.children.forEach(child => scaleNode(child, factor));
    }

    var tree = buildNode(wantedMaterialIndex, []).node;
    scaleNode(tree, quantity * shareToCraft(wantedMaterialIndex, noConsumer));
    sortByChainLength(tree);
    return tree;
}

function getTreeDepth(node) {
    return 1 + Math.max(0, ...node.children.map(getTreeDepth));
}

function getNumberOfSteps(node) {
    return 1 + node.children.reduce((sum, child) => sum + getNumberOfSteps(child), 0);
}

// The ingredient with the longest production chain comes first, for the same length the one with more steps in total.
// This way the first row of the table shows the longest chain in one line.
function sortByChainLength(node) {
    node.children.forEach(sortByChainLength);
    node.children.sort((a, b) => getTreeDepth(b) - getTreeDepth(a) || getNumberOfSteps(b) - getNumberOfSteps(a));
}

// ---------------------------------------------------------------------------------------------
// Everything the frontend needs for the wanted material.
// selectedRanks: Map materialIndex -> position of the wanted recipe in the ranking (default is 0, the cheapest)
// ---------------------------------------------------------------------------------------------

function calculateCrafting(wantedMaterialIndex, quantity, selectedRanks, settings) {
    var { plan, rankings } = rankRecipes(wantedMaterialIndex, settings);
    selectedRanks.forEach((rank, materialIndex) => {
        var ranking = rankings.get(materialIndex);
        if (ranking && ranking[rank]) {
            plan.set(materialIndex, ranking[rank].step);
        }
    });
    var production = calculateProduction(wantedMaterialIndex, plan, settings);
    var neededResources = production ? getResourceCosts(production) : [];
    neededResources.forEach(cost => { cost.quantity *= quantity; });
    return {
        rankings: rankings,
        isPossible: production !== null,
        neededResources: neededResources,
        tree: buildCraftingTree(wantedMaterialIndex, quantity, plan, settings)
    };
}
